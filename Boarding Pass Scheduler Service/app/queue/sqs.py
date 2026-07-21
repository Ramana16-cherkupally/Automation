import boto3
import json
from app.config.settings import (
    AWS_REGION,
    AWS_ENDPOINT_URL,
    SQS_LOW_PRIORITY_QUEUE_URL
)

sqs = boto3.client(
    "sqs",
    region_name=AWS_REGION,
    endpoint_url=AWS_ENDPOINT_URL or None  
)

def send_to_low_queue(message: dict):
    sqs.send_message(
        QueueUrl=SQS_LOW_PRIORITY_QUEUE_URL,
        MessageBody=json.dumps(message)
    )

