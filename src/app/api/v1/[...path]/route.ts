/**
 * Every /api/v1 path without a route of its own: answer in the API's error
 * envelope instead of the HTML 404 page.
 */
import { corsPreflightResponse, errorResponse } from "@/lib/api/http";

const notFound = () =>
  errorResponse(
    404,
    "NOT_FOUND",
    "Unknown API path. See /api/v1/openapi.json for the available operations.",
  );

export function GET() {
  return notFound();
}

export function POST() {
  return notFound();
}

export function PUT() {
  return notFound();
}

export function PATCH() {
  return notFound();
}

export function DELETE() {
  return notFound();
}

export function OPTIONS() {
  return corsPreflightResponse();
}
