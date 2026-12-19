import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Code } from 'aws-cdk-lib/aws-lambda';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { RetentionDays } from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3vectors from 'aws-cdk-lib/aws-s3vectors';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import { DynamoConstruct } from '../../construct/dynamo-construct';
import { LambdaConstruct } from '../../construct/lambda-construct';
import { S3Construct } from '../../construct/s3-construct';
import { AccessFactory } from '../access';
import { bedrockInvokeStatements } from '../agent';
import { ApiFactory } from '../api';
import { LayerFactory } from '../layer';
import { AgentConfig, DEFAULT_RAG_STRUCTURING_MODEL_ID, ParamsConfig } from '../shared/util/env-config';
import { PYTHON_RUNTIME } from '../shared/util/runtime';

export interface RagFactoryProps {
  params: ParamsConfig;
  layerFactory: LayerFactory;
  agent: AgentConfig;
  /** With both, the Conocimiento tab's API (knowledge-admin and its worker) is added too. */
  apiFactory?: ApiFactory;
  access?: AccessFactory;
}

/** Titan Text Embeddings v2 output size; the index must match it. */
export const RAG_EMBEDDING_DIMENSION = 1024;
const SEARCH_TIMEOUT = Duration.seconds(30);
// API Gateway cuts a request at 29 seconds, so the admin never needs more.
const ADMIN_TIMEOUT = Duration.seconds(29);
const ADMIN_MEMORY_MB = 512;
const WORKER_TIMEOUT = Duration.seconds(300);
const WORKER_MEMORY_MB = 1024;
const WORKER_MAX_CONCURRENCY = 5;
const KNOWLEDGE_ROUTE = '/admin/agent/knowledge/{proxy+}';
const UPLOAD_CORS_MAX_AGE = 3000;

/**
 * The knowledge base the agent searches (RAG_PROVIDER=s3vectors): an Amazon S3 Vectors bucket
 * and index (pay per use, no VPC) and the knowledge-search Lambda that embeds a question and
 * queries it. The agent calls the Lambda from its search_knowledge tool.
 *
 * With `apiFactory` and `access` it also owns what the Conocimiento tab needs: the `knowledge`
 * table, the private `knowledge` bucket (originals and extracted text), the jobs queue and its
 * worker, and the one `knowledge-admin` Lambda behind a single proxy route.
 */
export class RagFactory extends Construct {
  /** Only with RAG_PROVIDER=s3vectors; pgvector keeps its vectors in the person's own Postgres. */
  public readonly vectorBucket?: s3vectors.CfnVectorBucket;
  public readonly vectorIndex?: s3vectors.CfnIndex;
  public readonly searchFunction: LambdaConstruct;
  public readonly bucketName?: string;
  public readonly indexName?: string;
  public readonly table?: DynamoConstruct;
  public readonly documentsBucket?: S3Construct;
  public readonly jobsQueue?: sqs.Queue;
  public readonly jobsDeadLetterQueue?: sqs.Queue;
  public readonly adminFunction?: LambdaConstruct;
  public readonly workerFunction?: LambdaConstruct;

  constructor(scope: Construct, id: string, props: RagFactoryProps) {
    super(scope, id);

    const { params, layerFactory, agent, apiFactory, access } = props;
    const { envName, projectName, isProd } = params;
    const prefix = `${projectName}-${envName}`;
    const { account, partition, region } = Stack.of(this);
    const removalPolicy = isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;

    const isPgvector = agent.ragProvider === 'pgvector';
    const pgSecretArn = agent.ragPgvectorSecretArn ?? '';
    let indexArn = '';
    if (!isPgvector) {
      this.bucketName = `${prefix}-knowledge-vectors`;
      this.indexName = `${prefix}-knowledge`;

      this.vectorBucket = new s3vectors.CfnVectorBucket(this, 'VectorBucket', {
        vectorBucketName: this.bucketName,
      });
      this.vectorBucket.applyRemovalPolicy(removalPolicy);

      this.vectorIndex = new s3vectors.CfnIndex(this, 'VectorIndex', {
        vectorBucketName: this.bucketName,
        indexName: this.indexName,
        dataType: 'float32',
        dimension: RAG_EMBEDDING_DIMENSION,
        distanceMetric: 'cosine',
        // The fragment text is returned with each hit but never filtered on; filterable metadata is capped at 2 KB.
        metadataConfiguration: { nonFilterableMetadataKeys: ['text'] },
      });
      this.vectorIndex.addDependency(this.vectorBucket);
      this.vectorIndex.applyRemovalPolicy(removalPolicy);

      indexArn = `arn:${partition}:s3vectors:${region}:${account}:bucket/${this.bucketName}/index/${this.indexName}`;
    }

    const embeddingModel = agent.ragEmbeddingModelId ?? '';
    const logging = { logRetention: RetentionDays.ONE_MONTH, removalPolicy };
    const vectorEnvironment: Record<string, string> = {
      RAG_PROVIDER: agent.ragProvider ?? 's3vectors',
      RAG_EMBEDDING_MODEL_ID: embeddingModel,
      RAG_EMBEDDING_DIMENSION: String(RAG_EMBEDDING_DIMENSION),
      RAG_TOP_K: String(agent.ragTopK ?? 5),
      RAG_MIN_SCORE: String(agent.ragMinScore ?? 0.3),
      ...(isPgvector ? { RAG_PGVECTOR_SECRET_ARN: pgSecretArn } : { RAG_VECTOR_BUCKET: this.bucketName ?? '', RAG_VECTOR_INDEX: this.indexName ?? '' }),
    };

    // Bring your own VPC (a private database): the stack only joins it, it never creates a VPC or a NAT gateway.
    const ragVpc = agent.ragVpc;
    const vpc = ragVpc
      ? {
          vpc: ec2.Vpc.fromVpcAttributes(this, 'DatabaseVpc', { vpcId: ragVpc.vpcId, availabilityZones: Stack.of(this).availabilityZones }),
          subnets: { subnets: ragVpc.subnetIds.map((subnetId, i) => ec2.Subnet.fromSubnetId(this, `DatabaseSubnet${i}`, subnetId)) },
          securityGroups: ragVpc.securityGroupIds.length
            ? ragVpc.securityGroupIds.map((groupId, i) => ec2.SecurityGroup.fromSecurityGroupId(this, `DatabaseSecurityGroup${i}`, groupId))
            : undefined,
        }
      : undefined;

    this.searchFunction = new LambdaConstruct(this, 'KnowledgeSearchLambda', {
      functionName: `${prefix}-knowledge-search`,
      description: 'Knowledge base search: embeds a question and returns the closest published fragments',
      code: Code.fromAsset('src/lambda/knowledge/search'),
      handler: 'index.handler',
      runtime: PYTHON_RUNTIME,
      layers: [layerFactory.pythonCommonLayer.layer],
      environment: vectorEnvironment,
      timeout: SEARCH_TIMEOUT,
      logging,
      vpc,
    });

    const fn = this.searchFunction.function;
    if (isPgvector) {
      fn.addToRolePolicy(new iam.PolicyStatement({ sid: 'ReadDatabaseSecret', actions: ['secretsmanager:GetSecretValue'], resources: [pgSecretArn] }));
    } else {
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          sid: 'QueryKnowledgeIndex',
          actions: ['s3vectors:QueryVectors', 's3vectors:GetVectors'],
          resources: [indexArn],
        })
      );
    }
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'EmbedQuestion',
        actions: ['bedrock:InvokeModel'],
        resources: [`arn:${partition}:bedrock:${region}::foundation-model/${embeddingModel}`],
      })
    );

    if (apiFactory && access) {
      const structuringModelId = agent.ragStructuringModelId ?? DEFAULT_RAG_STRUCTURING_MODEL_ID;
      const visionModelId = agent.visionModelId || structuringModelId;

      this.table = new DynamoConstruct(this, 'KnowledgeTable', {
        params,
        tableConfig: {
          tableName: `${prefix}-knowledge`,
          partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
          sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
          billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        },
      });
      // The search Lambda reads the settings saved from the tab (results, minimum score, cite sources).
      this.table.table.grantReadData(fn);
      fn.addEnvironment('KNOWLEDGE_TABLE', this.table.tableName);

      // Original files and extracted text. Private: the browser only gets presigned URLs.
      this.documentsBucket = new S3Construct(this, 'KnowledgeBucket', {
        params,
        bucketConfig: {
          bucketName: `${prefix}-knowledge`,
          encryption: { type: 's3Managed' },
          blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
          enforceSSL: true,
          // The browser PUTs to presigned URLs, which carry their own authorization.
          cors: [
            {
              allowedMethods: [s3.HttpMethods.PUT],
              allowedOrigins: apiFactory.corsOrigins,
              allowedHeaders: ['*'],
              maxAge: UPLOAD_CORS_MAX_AGE,
            },
          ],
          lifecycleRules: [{ id: 'AbortIncompleteUploads', abortIncompleteMultipartUploadAfter: Duration.days(1) }],
        },
      });

      this.jobsDeadLetterQueue = new sqs.Queue(this, 'JobsDeadLetterQueue', {
        queueName: `${prefix}-knowledge-jobs-dlq`,
        retentionPeriod: Duration.days(14),
        enforceSSL: true,
      });
      // Three times the worker timeout, so a job that stalls is retried soon and goes to the DLQ after three receives.
      this.jobsQueue = new sqs.Queue(this, 'JobsQueue', {
        queueName: `${prefix}-knowledge-jobs`,
        visibilityTimeout: Duration.seconds(WORKER_TIMEOUT.toSeconds() * 3),
        retentionPeriod: Duration.hours(24),
        enforceSSL: true,
        deadLetterQueue: { queue: this.jobsDeadLetterQueue, maxReceiveCount: 3 },
      });

      const environment = {
        ...vectorEnvironment,
        KNOWLEDGE_TABLE: this.table.tableName,
        KNOWLEDGE_BUCKET: this.documentsBucket.bucketName,
        KNOWLEDGE_QUEUE_URL: this.jobsQueue.queueUrl,
        RAG_STRUCTURING_MODEL_ID: structuringModelId,
        RAG_VISION_MODEL_ID: visionModelId,
      };
      const vectorActions = ['s3vectors:PutVectors', 's3vectors:DeleteVectors', 's3vectors:QueryVectors', 's3vectors:GetVectors', 's3vectors:GetIndex'];
      const bucketObjects = `${this.documentsBucket.bucketArn}/*`;

      this.adminFunction = new LambdaConstruct(this, 'KnowledgeAdminLambda', {
        functionName: `${prefix}-knowledge-admin`,
        description: 'Conocimiento tab API: collections, documents, review, publish and search test',
        code: Code.fromAsset('src/lambda/knowledge/admin'),
        handler: 'index.handler',
        runtime: PYTHON_RUNTIME,
        layers: [layerFactory.pythonCommonLayer.layer],
        environment,
        timeout: ADMIN_TIMEOUT,
        memorySize: ADMIN_MEMORY_MB,
        logging,
        vpc,
      });
      this.workerFunction = new LambdaConstruct(this, 'KnowledgeWorkerLambda', {
        functionName: `${prefix}-knowledge-worker`,
        description: 'Conocimiento jobs: reads files and structures sections into draft fragments',
        code: Code.fromAsset('src/lambda/knowledge/admin'),
        handler: 'worker.handler',
        runtime: PYTHON_RUNTIME,
        layers: [layerFactory.pythonCommonLayer.layer],
        environment,
        timeout: WORKER_TIMEOUT,
        memorySize: WORKER_MEMORY_MB,
        logging,
        vpc,
      });

      const admin = this.adminFunction.function;
      const worker = this.workerFunction.function;
      for (const lambda of [admin, worker]) {
        this.table.table.grantReadWriteData(lambda);
        lambda.addToRolePolicy(
          new iam.PolicyStatement({ sid: 'KnowledgeObjects', actions: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'], resources: [bucketObjects] })
        );
        lambda.addToRolePolicy(
          new iam.PolicyStatement({ sid: 'KnowledgeObjectsList', actions: ['s3:ListBucket'], resources: [this.documentsBucket.bucketArn] })
        );
        if (isPgvector) {
          // The admin saves the connection from the tab (PutSecretValue); the worker only reads it.
          const secretActions = lambda === admin ? ['secretsmanager:GetSecretValue', 'secretsmanager:PutSecretValue'] : ['secretsmanager:GetSecretValue'];
          lambda.addToRolePolicy(new iam.PolicyStatement({ sid: 'DatabaseSecret', actions: secretActions, resources: [pgSecretArn] }));
        } else {
          lambda.addToRolePolicy(new iam.PolicyStatement({ sid: 'KnowledgeVectors', actions: vectorActions, resources: [indexArn] }));
        }
        lambda.addToRolePolicy(
          new iam.PolicyStatement({
            sid: 'EmbedFragments',
            actions: ['bedrock:InvokeModel'],
            resources: [`arn:${partition}:bedrock:${region}::foundation-model/${embeddingModel}`],
          })
        );
        access.grantRead(lambda);
      }
      this.jobsQueue.grantSendMessages(admin);
      worker.addEventSource(new SqsEventSource(this.jobsQueue, { batchSize: 1, maxConcurrency: WORKER_MAX_CONCURRENCY }));
      // Structuring and reading scans: exactly the models chosen, nothing else of Bedrock.
      const modelIds = Array.from(new Set([structuringModelId, visionModelId]));
      modelIds.forEach((modelId, index) => {
        bedrockInvokeStatements(Stack.of(this), modelId, `RagModel${index}`).forEach((statement) => worker.addToRolePolicy(statement));
      });

      apiFactory.restApi.addRoute({ path: KNOWLEDGE_ROUTE, method: 'ANY', lambda: admin });
    }
  }

  /** The agent may call the search Lambda and nothing else of this module. */
  grantAgentSearch(role: iam.IRole): void {
    this.searchFunction.function.grantInvoke(role);
  }
}
