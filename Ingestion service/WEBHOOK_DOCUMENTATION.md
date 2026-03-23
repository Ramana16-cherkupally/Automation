# Zoho Desk Webhook Integration

## Overview
This document describes the webhook endpoint for ingesting ticket events from Zoho Desk.

## Webhook Endpoint

### URL
```
POST /webhooks/zoho-desk
```

### Supported Events
- `ticket.add` - New ticket created
- `ticket.update` - Existing ticket updated

## Request Format

Zoho Desk sends webhook payloads with the following structure:

```json
{
  "module": "tickets",
  "action": "add",
  "event": {
    "id": "ticket_id",
    "subject": "Ticket Subject",
    "description": "Ticket description",
    "status": "Open",
    "priority": "High",
    "assigned_to": {
      "id": "user_id",
      "name": "Agent Name"
    },
    "customer": {
      "id": "customer_id",
      "name": "Customer Name"
    },
    "created_time": "2024-01-01T10:00:00Z",
    "modified_time": "2024-01-01T10:00:00Z",
    "custom_fields": {}
  },
  "timestamp": "2024-01-01T10:00:00Z"
}
```

## Response Format

Successful webhook processing returns:

```json
{
  "success": true,
  "message": "Ticket {ticket_id} ingested successfully",
  "event_id": "ticket_id"
}
```

Error response:

```json
{
  "statusCode": 400,
  "message": "Error message describing what went wrong",
  "detail": "Additional error details"
}
```

## Configuration in Zoho Desk

To configure Zoho Desk to send webhooks to your service:

1. Log in to Zoho Desk
2. Navigate to **Settings > Developer Space > Webhooks**
3. Click **+ Add Webhook**
4. Configure the following:
   - **Name**: Uniglobe Ingestion Service
   - **URL**: `https://your-domain.com/webhooks/zoho-desk`
   - **Events**: Select "Tickets > Add" and "Tickets > Update"
   - **Authentication**: (Configure if required)
   - **Active**: Enable the webhook

## Event Handlers

### Ticket Add Event (ticket.add)
Triggered when a new ticket is created in Zoho Desk.

**File**: `app/services/webhook_handler.py` - `handle_ticket_add()`

**Business Logic to Implement**:
- Store ticket data in database
- Send notifications to relevant teams
- Trigger automated workflows
- Validate ticket information
- Create related records if needed

### Ticket Update Event (ticket.update)
Triggered when an existing ticket is modified.

**File**: `app/services/webhook_handler.py` - `handle_ticket_update()`

**Business Logic to Implement**:
- Update ticket data in database
- Track changes/audit log
- Trigger conditional workflows based on status changes
- Update related records
- Send notifications for specific updates

## Health Check Endpoint

To verify the webhook service is running:

```
GET /webhooks/health
```

Response:
```json
{
  "status": "healthy",
  "message": "Webhook service is operational"
}
```

## Implementation Notes

### Project Structure
```
Ingestion service/
├── main.py                 # FastAPI application entry point
├── app/
│   ├── __init__.py
│   ├── models/             # Pydantic data models
│   │   ├── __init__.py
│   │   └── zoho_desk.py    # Zoho Desk models
│   ├── routers/            # API endpoints
│   │   ├── __init__.py
│   │   └── webhooks.py     # Webhook endpoints
│   ├── services/           # Business logic
│   │   ├── __init__.py
│   │   └── webhook_handler.py
│   └── config/             # Configuration
│       ├── __init__.py
│       └── settings.py
├── .env.example            # Environment variables template
└── requirements.txt        # Python dependencies
```

### Environment Variables
Copy `.env.example` to `.env` and configure:
- `ZOHO_DESK_API_KEY`: Your Zoho Desk API key
- `ZOHO_DESK_ORG_ID`: Your Zoho Desk organization ID
- `WEBHOOK_SECRET`: Secret for webhook validation (optional)

### Logging
All webhook events are logged with INFO level. Check logs for:
- Incoming webhook details
- Processing status
- Any errors or warnings

Run with:
```bash
uvicorn main:app --reload --log-level info
```

## Testing the Webhook

### Using cURL
```bash
curl -X POST http://localhost:8000/webhooks/zoho-desk \
  -H "Content-Type: application/json" \
  -d '{
    "module": "tickets",
    "action": "add",
    "event": {
      "id": "123456",
      "subject": "Test Ticket",
      "description": "This is a test",
      "status": "Open",
      "priority": "High"
    }
  }'
```

### Health Check
```bash
curl http://localhost:8000/webhooks/health
```

## Error Handling

The webhook endpoint handles the following error scenarios:

1. **Missing Required Fields** (400 Bad Request)
   - Returns error if `module` or `action` is missing

2. **Unsupported Module** (400 Bad Request)
   - Currently only supports `tickets` module

3. **Unsupported Action** (400 Bad Request)
   - Only `add` and `update` actions are supported

4. **Processing Error** (500 Internal Server Error)
   - Generic server error during webhook processing

## Security Considerations

1. **CORS**: Currently allows all origins. Restrict in production:
   ```python
   allow_origins=["https://zoho-desk.com"]
   ```

2. **Authentication**: Consider adding webhook signature verification
   - Zoho Desk provides webhook signatures for validation

3. **Rate Limiting**: Add rate limiting middleware for production

4. **Timeout**: Webhook processing timeout is set to 30 seconds

## Future Enhancements

- [ ] Webhook signature verification
- [ ] Retry mechanism for failed webhooks
- [ ] Dead letter queue for failed events
- [ ] Webhook event filtering
- [ ] Batch processing for multiple events
- [ ] Database persistence
- [ ] Event audit logging
- [ ] Webhook acknowledgment tracking
