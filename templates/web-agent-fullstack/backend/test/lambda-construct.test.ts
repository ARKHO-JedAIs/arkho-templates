import { describe, it, expect } from 'vitest';
import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { Vpc } from 'aws-cdk-lib/aws-ec2';
import { Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { Code, Runtime } from 'aws-cdk-lib/aws-lambda';
import { LambdaConstruct } from '../lib/construct/lambda-construct';

const VPC_POLICY = 'service-role/AWSLambdaVPCAccessExecutionRole';

function managedPolicyNames(template: Template): string[] {
  return Object.values(template.findResources('AWS::IAM::Role')).flatMap((role: any) =>
    (role.Properties.ManagedPolicyArns ?? []).map((arn: any) => JSON.stringify(arn))
  );
}

function build(options: { vpc: boolean; customRole: boolean }): Template {
  const stack = new cdk.Stack(new cdk.App(), 'Stack');
  const customRole = options.customRole ? new Role(stack, 'Custom', { assumedBy: new ServicePrincipal('lambda.amazonaws.com') }) : undefined;
  new LambdaConstruct(stack, 'Fn', {
    functionName: 'demo-dev-fn',
    code: Code.fromInline('def handler(event, context): return {}'),
    handler: 'index.handler',
    runtime: Runtime.PYTHON_3_12,
    customRole,
    vpc: options.vpc ? { vpc: new Vpc(stack, 'Vpc') } : undefined,
  });
  return Template.fromStack(stack);
}

describe('LambdaConstruct in a VPC', () => {
  it('gives the VPC access policy to the role it creates', () => {
    expect(managedPolicyNames(build({ vpc: true, customRole: false })).some((arn) => arn.includes('AWSLambdaVPCAccessExecutionRole'))).toBe(true);
    expect(VPC_POLICY).toContain('AWSLambdaVPCAccessExecutionRole');
  });

  it('gives the VPC access policy to a custom role too', () => {
    const names = managedPolicyNames(build({ vpc: true, customRole: true }));
    expect(names.filter((arn) => arn.includes('AWSLambdaVPCAccessExecutionRole')).length).toBe(1);
  });

  it('does not add it outside a VPC', () => {
    for (const customRole of [false, true]) {
      expect(managedPolicyNames(build({ vpc: false, customRole })).some((arn) => arn.includes('AWSLambdaVPCAccessExecutionRole'))).toBe(false);
    }
  });
});
