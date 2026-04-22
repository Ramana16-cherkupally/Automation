# AWS Lambda Python 3.11 base image
# Provides the Lambda runtime interface client (RIC) out of the box
FROM public.ecr.aws/lambda/python:3.11

# Set environment variables
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1

# Install system dependencies
RUN dnf install -y gcc && dnf clean all

# Copy requirements
COPY requirements.txt ${LAMBDA_TASK_ROOT}/

# Install Python dependencies into Lambda task root
RUN pip install --upgrade pip && \
    pip install -r ${LAMBDA_TASK_ROOT}/requirements.txt --target "${LAMBDA_TASK_ROOT}"

# Copy application code
COPY . ${LAMBDA_TASK_ROOT}/

# Lambda handler — points to the SQS `handler` function in main.py.
# Configure the Lambda's SQS event source mapping with
# ReportBatchItemFailures enabled so partial-batch retries work.
CMD ["main.handler"]
