"""The AWS pieces of the knowledge admin behind small interfaces, so the logic is tested with fakes."""
import os
from decimal import Decimal

import boto3

PRESIGN_SECONDS = 900


def plain(value):
    """DynamoDB hands back Decimal; the rest of the code and the JSON answers want int and float."""
    if isinstance(value, Decimal):
        return int(value) if value == value.to_integral_value() else float(value)
    if isinstance(value, dict):
        return {key: plain(item) for key, item in value.items()}
    if isinstance(value, list):
        return [plain(item) for item in value]
    return value


class DynamoRepo:
    """One table, keys ``pk`` and ``sk``."""

    def __init__(self, table_name: str | None = None, table=None):
        self.table_name = table_name or os.environ["KNOWLEDGE_TABLE"]
        self._table = table

    @property
    def table(self):
        if self._table is None:
            self._table = boto3.resource("dynamodb").Table(self.table_name)
        return self._table

    def get(self, pk: str, sk: str) -> dict | None:
        item = self.table.get_item(Key={"pk": pk, "sk": sk}).get("Item")
        return plain(item) if item else None

    def put(self, item: dict) -> None:
        self.table.put_item(Item={key: value for key, value in item.items() if value is not None})

    def delete(self, pk: str, sk: str) -> None:
        self.table.delete_item(Key={"pk": pk, "sk": sk})

    def query(self, pk: str, prefix: str | None = None) -> list[dict]:
        from boto3.dynamodb.conditions import Key

        condition = Key("pk").eq(pk)
        if prefix:
            condition = condition & Key("sk").begins_with(prefix)
        items, token = [], None
        while True:
            page = self.table.query(KeyConditionExpression=condition, **({"ExclusiveStartKey": token} if token else {}))
            items += page.get("Items", [])
            token = page.get("LastEvaluatedKey")
            if not token:
                return [plain(item) for item in items]

    def increment(self, pk: str, sk: str, field: str, amount: int) -> int:
        response = self.table.update_item(
            Key={"pk": pk, "sk": sk},
            UpdateExpression="ADD #f :n",
            ExpressionAttributeNames={"#f": field},
            ExpressionAttributeValues={":n": amount},
            ReturnValues="UPDATED_NEW",
        )
        return int(response["Attributes"][field])


class S3Blobs:
    def __init__(self, bucket: str | None = None, client=None):
        self.bucket = bucket or os.environ["KNOWLEDGE_BUCKET"]
        self._client = client

    @property
    def client(self):
        if self._client is None:
            self._client = boto3.client("s3")
        return self._client

    def put_text(self, key: str, text: str) -> None:
        self.client.put_object(Bucket=self.bucket, Key=key, Body=text.encode("utf-8"), ContentType="text/plain; charset=utf-8")

    def get_bytes(self, key: str) -> bytes:
        return self.client.get_object(Bucket=self.bucket, Key=key)["Body"].read()

    def get_text(self, key: str) -> str:
        return self.get_bytes(key).decode("utf-8")

    def size(self, key: str) -> int | None:
        try:
            return int(self.client.head_object(Bucket=self.bucket, Key=key)["ContentLength"])
        except Exception:  # noqa: BLE001 - a missing object is the answer
            return None

    def delete_prefix(self, prefix: str) -> None:
        token = None
        while True:
            page = self.client.list_objects_v2(Bucket=self.bucket, Prefix=prefix, **({"ContinuationToken": token} if token else {}))
            keys = [{"Key": item["Key"]} for item in page.get("Contents", [])]
            if keys:
                self.client.delete_objects(Bucket=self.bucket, Delete={"Objects": keys})
            token = page.get("NextContinuationToken")
            if not token:
                return

    def delete(self, key: str) -> None:
        self.client.delete_object(Bucket=self.bucket, Key=key)

    def presign_put(self, key: str, mime_type: str, size: int) -> str:
        """ContentLength is a signed header: S3 refuses a body of another length."""
        return self.client.generate_presigned_url(
            "put_object",
            Params={"Bucket": self.bucket, "Key": key, "ContentType": mime_type, "ContentLength": size},
            ExpiresIn=PRESIGN_SECONDS,
        )


class SqsQueue:
    def __init__(self, url: str | None = None, client=None):
        self.url = url or os.environ["KNOWLEDGE_QUEUE_URL"]
        self._client = client

    @property
    def client(self):
        if self._client is None:
            self._client = boto3.client("sqs")
        return self._client

    def send(self, body: str) -> None:
        self.client.send_message(QueueUrl=self.url, MessageBody=body)
