// Only explicit provider rejections are safe to retry. Network failures,
// timeouts and 5xx responses may follow an accepted message.
export class DeliveryRejected extends Error {}

export function deliveryError(message: string, status: number | null) {
  return status && [400, 401, 403, 413, 422, 429].includes(status)
    ? new DeliveryRejected(message)
    : new Error(message);
}
