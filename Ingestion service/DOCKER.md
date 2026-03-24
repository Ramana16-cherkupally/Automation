# Docker Setup for Uniglobe Ingestion Service

## Overview
This document describes how to build and run the Ingestion Service using Docker.

## Prerequisites
- Docker installed (version 20.10+)
- Docker Compose installed (version 1.29+)
- Or just Docker if you prefer to run commands manually

## Quick Start

### Option 1: Using Docker Compose (Recommended for Development)

> **Note:** The `docker-compose.yml` is configured for **development** (hot reload enabled, local code mounted). For production, use Option 2 or deploy via AWS ECR (see [Production Deployment](#production-deployment)).

```bash
# Build and run the service
docker-compose up -d

# Check logs
docker-compose logs -f ingestion-service

# Stop the service
docker-compose down
```

### Option 2: Using Docker Commands

```bash
# Build the image
docker build -t uniglobe-ingestion-service:1.0.0 .

# Run the container
docker run -d \
  --name uniglobe-ingestion-service \
  -p 8000:8000 \
  -e ENVIRONMENT=production \
  uniglobe-ingestion-service:1.0.0

# View logs
docker logs -f uniglobe-ingestion-service

# Stop the container
docker stop uniglobe-ingestion-service

# Remove the container
docker rm uniglobe-ingestion-service
```

## Configuration

### Environment Variables

Set these variables in `docker-compose.yml` or when running Docker:

```yaml
environment:
  - ENVIRONMENT=production
  - APP_NAME=Uniglobe Ingestion Service
  - APP_VERSION=1.0.0
  - ZOHO_DESK_API_KEY=your_api_key_here
  - ZOHO_DESK_ORG_ID=your_org_id_here
  - WEBHOOK_SECRET=your_webhook_secret_here
```

### Using Environment File

Create a `.env` file in the service directory:

```env
ENVIRONMENT=production
APP_NAME=Uniglobe Ingestion Service
APP_VERSION=1.0.0
ZOHO_DESK_API_KEY=your_api_key_here
ZOHO_DESK_ORG_ID=your_org_id_here
WEBHOOK_SECRET=your_webhook_secret_here
```

Then update `docker-compose.yml`:

```yaml
env_file:
  - .env
```

## Health Check

The service includes a health check endpoint. Verify it's running:

```bash
# Check container health
docker ps

# Or test the endpoint
curl http://localhost:8000/health
```

Expected response:
```json
{
  "status": "healthy",
  "service": "Uniglobe Ingestion Service"
}
```

> **Note:** The Docker image healthcheck uses Python's `urllib` (no `curl` required). The `docker-compose.yml` healthcheck uses `curl`, which requires `curl` to be installed in the container. If the compose healthcheck fails, install `curl` in the Dockerfile or switch to the Python-based check used in the Dockerfile's `HEALTHCHECK` directive.

## Port Mapping

The service runs on port 8000 inside the container. You can map it to a different host port:

```bash
# Map to port 3000 on host
docker run -p 3000:8000 uniglobe-ingestion-service:1.0.0
```

Or update `docker-compose.yml`:

```yaml
ports:
  - "3000:8000"  # Changed from 8000:8000
```

## Building Custom Images

### With specific tag
```bash
docker build -t uniglobe-ingestion-service:latest .
docker build -t <aws_account_id>.dkr.ecr.<region>.amazonaws.com/uniglobe-ingestion-service:1.0.0 .
```

### For different Python versions
Edit the Dockerfile's `FROM` line:

```dockerfile
FROM python:3.11-slim    # Current
FROM python:3.10-slim    # Alternative
FROM python:3.12-slim    # Newer version
```

## Production Deployment

### Using AWS Elastic Container Registry (ECR)

```bash
# Authenticate Docker to your ECR registry
aws ecr get-login-password --region <region> | \
  docker login --username AWS --password-stdin <aws_account_id>.dkr.ecr.<region>.amazonaws.com

# Create the ECR repository (one-time)
aws ecr create-repository --repository-name uniglobe-ingestion-service --region <region>

# Build and tag for ECR
docker build -t uniglobe-ingestion-service:1.0.0 .
docker tag uniglobe-ingestion-service:1.0.0 \
  <aws_account_id>.dkr.ecr.<region>.amazonaws.com/uniglobe-ingestion-service:1.0.0

# Push to ECR
docker push <aws_account_id>.dkr.ecr.<region>.amazonaws.com/uniglobe-ingestion-service:1.0.0

# Run from ECR
docker run -d \
  -p 8000:8000 \
  <aws_account_id>.dkr.ecr.<region>.amazonaws.com/uniglobe-ingestion-service:1.0.0
```

Replace `<region>` and `<aws_account_id>` with your actual values (e.g., `ap-southeast-1`, `123456789012`).

### Deploying to AWS ECS (Fargate)

1. Push the image to ECR (above)
2. Create an ECS Task Definition pointing to the ECR image
3. Set environment variables (`ZOHO_DESK_API_KEY`, `ZOHO_DESK_ORG_ID`, `WEBHOOK_SECRET`) via ECS Task Definition environment variables or AWS Secrets Manager
4. Create an ECS Service with the task definition
5. Attach an Application Load Balancer (ALB) if public-facing

```bash
# Update an existing ECS service to use the new image
aws ecs update-service \
  --cluster <cluster-name> \
  --service <service-name> \
  --force-new-deployment
```

### Using Docker Hub

```bash
# Build with Docker Hub username
docker build -t yourusername/uniglobe-ingestion:1.0.0 .

# Push to Docker Hub
docker push yourusername/uniglobe-ingestion:1.0.0

# Run from Docker Hub
docker run -d -p 8000:8000 yourusername/uniglobe-ingestion:1.0.0
```

## Debugging

### View container logs
```bash
docker logs uniglobe-ingestion-service
docker logs -f uniglobe-ingestion-service  # Follow logs
docker logs --tail 100 uniglobe-ingestion-service  # Last 100 lines
```

### Execute commands in container
```bash
# Interactive bash shell
docker exec -it uniglobe-ingestion-service /bin/bash

# Run Python command
docker exec uniglobe-ingestion-service python -c "import fastapi; print(fastapi.__version__)"
```

### Inspect image
```bash
# List layers
docker history uniglobe-ingestion-service:1.0.0

# View detailed info
docker inspect uniglobe-ingestion-service:1.0.0
```

## Cleaning Up

```bash
# Stop and remove container
docker-compose down

# Remove image
docker rmi uniglobe-ingestion-service:1.0.0

# Clean up unused resources
docker system prune -a

# Remove volumes (be careful!)
docker volume prune
```

## Troubleshooting

### Container exits immediately
```bash
# Check logs
docker logs uniglobe-ingestion-service

# Common causes:
# - Import errors: Check requirements.txt
# - Port already in use: Change port mapping
# - Missing environment variables: Check docker-compose.yml
```

### Port already in use
```bash
# Find process using port 8000
lsof -i :8000
# or on Windows
netstat -ano | findstr :8000

# Change port in docker-compose.yml or use different port:
docker run -p 8001:8000 uniglobe-ingestion-service:1.0.0
```

### Slow startup
- Increase `start_period` in healthcheck
- Check system resources
- Review application logs

## Advanced Configuration

### Custom network
```yaml
networks:
  uniglobe-network:
    driver: bridge
    ipam:
      config:
        - subnet: 172.20.0.0/16
```

### Volume mounts
```yaml
volumes:
  - ./logs:/app/logs           # Application logs
  - ./config:/app/config       # Configuration files
  - uniglobe-data:/app/data   # Named volume
```

### Resource limits
```yaml
deploy:
  resources:
    limits:
      cpus: '1'
      memory: 512M
    reservations:
      cpus: '0.5'
      memory: 256M
```

## Performance Tips

1. **Use specific version tags** instead of `latest`
2. **Multi-stage builds** for smaller images (if needed)
3. **Cache layers** by ordering Dockerfile commands from least to most frequently changed
4. **Use .dockerignore** to exclude unnecessary files
5. **Run as non-root user** for security

## Security Best Practices

1. Never commit `.env` files with secrets
2. Use environment variables for sensitive data
3. Use official base images (python:3.11-slim)
4. Keep images up to date
5. Use image scanning tools (trivy, snyk)
6. Use secrets management (Docker Secrets, Vault)

## Next Steps

- Set up CI/CD pipeline (e.g. GitHub Actions) to build and push images to AWS ECR
- Deploy to AWS ECS (Fargate) or EKS
- Store secrets (`ZOHO_DESK_API_KEY`, `WEBHOOK_SECRET`) in AWS Secrets Manager and inject via ECS Task Definition
- Implement image security scanning (AWS ECR has built-in scanning, or use Trivy/Snyk)
- Set up monitoring and logging via AWS CloudWatch
