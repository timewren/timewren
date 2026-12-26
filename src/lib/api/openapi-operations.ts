/**
 * Names, descriptions and shared responses for the OpenAPI operations, added
 * after the document is built so that openapi.ts stays about shapes.
 *
 * Client generators use `operationId` for method names, so treat a released
 * value as stable. openapi-completeness.test.ts fails for a missing entry.
 */

/** "METHOD /path" (without /api/v1) → [operationId, description?] */
const OPERATIONS: Record<string, [string, string?]> = {
  "GET /me": ["getMe"],
  "GET /clients": ["listClients"],
  "POST /clients": ["createClient", "Creates a client."],
  "GET /clients/{id}": ["getClient", "Returns one client."],
  "PATCH /clients/{id}": [
    "updateClient",
    "Changes only the fields that are sent.",
  ],
  "DELETE /clients/{id}": [
    "archiveClient",
    "Archives the client. Nothing is deleted.",
  ],
  "GET /projects": ["listProjects", "Lists the projects the key can see."],
  "POST /projects": ["createProject", "Creates a project."],
  "GET /projects/{id}": ["getProject", "Returns one project."],
  "PATCH /projects/{id}": [
    "updateProject",
    "Changes only the fields that are sent.",
  ],
  "DELETE /projects/{id}": [
    "archiveProject",
    "Archives the project. Nothing is deleted.",
  ],
  "GET /projects/{id}/expenses": ["listProjectExpenses"],
  "POST /projects/{id}/expenses": [
    "createProjectExpense",
    "Adds a material or expense to the project (job).",
  ],
  "GET /projects/{id}/mileage": [
    "listProjectMileage",
    "Owners and admins see every employee's trips; members see their own.",
  ],
  "POST /projects/{id}/mileage": ["createProjectMileage"],
  "GET /time-entries": ["listTimeEntries", "Lists time entries."],
  "POST /time-entries": ["createTimeEntry", "Logs one time entry."],
  "POST /time-entries/batch": ["batchTimeEntries"],
  "GET /time-entries/{id}": ["getTimeEntry", "Returns one time entry."],
  "PATCH /time-entries/{id}": [
    "updateTimeEntry",
    "Changes only the fields that are sent.",
  ],
  "DELETE /time-entries/{id}": ["deleteTimeEntry", "Deletes the time entry."],
  "GET /invoices": ["listInvoices"],
  "POST /invoices": ["createInvoice", "Creates a draft invoice."],
  "POST /invoices/from-time-entries": ["createInvoiceFromTimeEntries"],
  "GET /invoices/{id}": ["getInvoice", "Returns one invoice."],
  "PATCH /invoices/{id}": [
    "updateInvoice",
    "Changes only the fields that are sent. Status changes must be allowed from the current status.",
  ],
  "DELETE /invoices/{id}": ["deleteInvoice"],
  "POST /invoices/{id}/send": ["sendInvoice"],
  "POST /invoices/{id}/mark-paid": [
    "markInvoicePaid",
    "Sets the invoice to paid, on `paidDate` if it is sent and otherwise now.",
  ],
  "GET /invoices/{id}/missing-prices": [
    "listMissingInvoicePrices",
    "Lists the invoice lines that need a price before the invoice can be sent.",
  ],
  "POST /invoices/{id}/missing-prices": ["setMissingInvoicePrices"],
  "GET /invoices/{id}/lines": [
    "listInvoiceLines",
    "Lists the lines of an invoice.",
  ],
  "POST /invoices/{id}/lines": ["createInvoiceLine", "Adds an invoice line."],
  "PATCH /invoices/{id}/lines/{lineId}": [
    "updateInvoiceLine",
    "Changes only the fields that are sent.",
  ],
  "DELETE /invoices/{id}/lines/{lineId}": [
    "deleteInvoiceLine",
    "Removes the line from the invoice.",
  ],
  "GET /prepaid-packages": [
    "listPrepaidPackages",
    "Lists prepaid packages (klippekort) with their balance.",
  ],
  "POST /prepaid-packages": [
    "createPrepaidPackage",
    "Creates a prepaid package. No invoice is created.",
  ],
  "GET /prepaid-packages/{id}": [
    "getPrepaidPackage",
    "Returns one prepaid package.",
  ],
  "PATCH /prepaid-packages/{id}": [
    "updatePrepaidPackage",
    "Changes only the fields that are sent.",
  ],
  "DELETE /prepaid-packages/{id}": ["archivePrepaidPackage"],
  "GET /tasks": ["listTasks", "Lists tasks."],
  "POST /tasks": ["createTask", "Creates a task."],
  "GET /tasks/{id}": ["getTask", "Returns one task."],
  "PATCH /tasks/{id}": ["updateTask", "Changes only the fields that are sent."],
  "DELETE /tasks/{id}": [
    "deleteTask",
    "Deletes the task permanently, with its subtasks, comments and attachments. Refused with 409 unless confirm is true, in the query or in the body.",
  ],
  "GET /reports/unbilled": ["getUnbilledReport"],
  "GET /reports/time-summary": ["getTimeSummaryReport"],
  "GET /reports/revenue": ["getRevenueReport"],
  "GET /webhooks": ["listWebhooks"],
  "POST /webhooks": ["createWebhook"],
  "GET /webhooks/event-types": [
    "listWebhookEventTypes",
    "Lists the events a webhook can subscribe to.",
  ],
  "GET /webhooks/{id}": ["getWebhook", "Returns one webhook."],
  "PATCH /webhooks/{id}": [
    "updateWebhook",
    "Changes only the fields that are sent.",
  ],
  "DELETE /webhooks/{id}": ["deleteWebhook", "Deletes the webhook."],
  "POST /webhooks/{id}/test": ["testWebhook"],
  "GET /webhooks/{id}/deliveries": [
    "listWebhookDeliveries",
    "Lists the recent deliveries of a webhook.",
  ],
  "GET /timer": ["getTimer"],
  "POST /timer": ["syncTimer"],
  "DELETE /timer": ["discardTimer"],
  "POST /timer/stop": ["stopTimer"],
  "GET /rate-history": ["listRateHistory"],
  "GET /rate-changes": ["listRateChanges"],
  "POST /rate-changes": ["createRateChange"],
  "DELETE /rate-changes/{id}": ["cancelRateChange"],
};

export function withOperationMetadata<T extends { paths: object }>(spec: T): T {
  const paths = spec.paths as Record<
    string,
    Record<
      string,
      {
        operationId?: string;
        description?: string;
        responses: Record<string, unknown>;
      }
    >
  >;
  for (const [path, operations] of Object.entries(paths)) {
    for (const [method, operation] of Object.entries(operations)) {
      const entry =
        OPERATIONS[`${method.toUpperCase()} ${path.replace("/api/v1", "")}`];
      if (entry) {
        const [operationId, description] = entry;
        operation.operationId = operationId;
        operation.description ??= description;
      }
      operation.responses["429"] ??= {
        $ref: "#/components/responses/TooManyRequests",
      };
      operation.responses["500"] ??= {
        $ref: "#/components/responses/InternalError",
      };
    }
  }
  const { responses } = (
    spec as unknown as { components: { responses: Record<string, unknown> } }
  ).components;
  const content = {
    "application/json": { schema: { $ref: "#/components/schemas/Error" } },
  };
  responses.TooManyRequests = {
    description:
      "TOO_MANY_REQUESTS: the rate limit is used up. Wait for the number of seconds in Retry-After.",
    headers: { "Retry-After": { schema: { type: "integer" } } },
    content,
  };
  responses.InternalError = {
    description: "INTERNAL_SERVER_ERROR: an unexpected error on the server.",
    content,
  };
  return spec;
}
