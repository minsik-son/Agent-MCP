/**
 * The demo shop's OpenAPI document: what the business uploads to the Agent Gate
 * console. `x-agent-gate-pii` marks tell the gateway which response fields are
 * personal information (ADR-7), on top of its own detectors.
 */
const address = {
  type: "object",
  properties: {
    name: { type: "string", "x-agent-gate-pii": "mask" },
    phone: { type: "string", "x-agent-gate-pii": "mask" },
    line1: { type: "string", "x-agent-gate-pii": "mask" },
    city: { type: "string" },
    province: { type: "string" },
    postalCode: { type: "string", "x-agent-gate-pii": "mask" },
  },
};

const order = {
  type: "object",
  properties: {
    id: { type: "string" },
    status: { type: "string", enum: ["processing", "shipped", "delivered", "cancelled"] },
    placedAt: { type: "string", format: "date-time" },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: { sku: { type: "string" }, name: { type: "string" }, quantity: { type: "integer" }, unitPrice: { type: "number" } },
      },
    },
    total: { type: "number" },
    currency: { type: "string" },
    shipTo: address,
    contactEmail: { type: "string", "x-agent-gate-pii": "mask" },
    cancelReason: { type: "string" },
  },
};

const orderId = {
  name: "orderId",
  in: "path",
  required: true,
  description: "The order id, for example ord_5001.",
  schema: { type: "string", pattern: "^ord_[0-9]{4}$" },
};

const errors = {
  "401": { description: "The request did not carry a valid Agent Gate user assertion." },
  "404": { description: "No such order for this customer." },
};

export function openApiDocument(publicUrl: string): Record<string, unknown> {
  return {
    openapi: "3.1.0",
    info: {
      title: "Maple Tea Co. API",
      version: "1.0.0",
      description: "Demo store API for Agent Gate. Every call acts for the signed-in customer named in the user assertion.",
    },
    servers: [{ url: `${publicUrl}/api` }],
    paths: {
      "/me": {
        get: {
          operationId: "getMyProfile",
          summary: "Get the signed-in customer's profile",
          responses: {
            "200": {
              description: "The customer.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      id: { type: "string" },
                      name: { type: "string", "x-agent-gate-pii": "mask" },
                      email: { type: "string", "x-agent-gate-pii": "mask" },
                      phone: { type: "string", "x-agent-gate-pii": "mask" },
                      address: { type: "object", properties: { line1: address.properties.line1, city: address.properties.city, province: address.properties.province, postalCode: address.properties.postalCode } },
                    },
                  },
                },
              },
            },
            "401": errors["401"],
          },
        },
      },
      "/orders": {
        get: {
          operationId: "listOrders",
          summary: "List the customer's orders, newest first",
          parameters: [
            {
              name: "status",
              in: "query",
              required: false,
              description: "Only orders with this status.",
              schema: { type: "string", enum: ["processing", "shipped", "delivered", "cancelled"] },
            },
          ],
          responses: {
            "200": {
              description: "The orders.",
              content: { "application/json": { schema: { type: "object", properties: { orders: { type: "array", items: order } } } } },
            },
            "401": errors["401"],
          },
        },
      },
      "/orders/{orderId}": {
        get: {
          operationId: "getOrder",
          summary: "Get one of the customer's orders",
          parameters: [orderId],
          responses: {
            "200": { description: "The order.", content: { "application/json": { schema: order } } },
            ...errors,
          },
        },
      },
      "/orders/{orderId}/cancel": {
        post: {
          operationId: "cancelOrder",
          summary: "Cancel an order that has not shipped yet",
          description: "Only orders that are still processing can be cancelled. Send the same Idempotency-Key to retry safely.",
          parameters: [orderId],
          requestBody: {
            required: false,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { reason: { type: "string", maxLength: 200, description: "Why the customer is cancelling." } },
                },
              },
            },
          },
          responses: {
            "200": { description: "The cancelled order.", content: { "application/json": { schema: order } } },
            "409": { description: "The order has already shipped or was cancelled." },
            ...errors,
          },
        },
      },
    },
  };
}
