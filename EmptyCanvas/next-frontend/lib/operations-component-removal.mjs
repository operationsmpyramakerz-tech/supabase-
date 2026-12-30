const EPS = 1e-9;
const key = value => String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const number = value => value == null || value === "" ? null : Number(value);
const zero = value => {
  const n=number(value);
  return n !== null && Number.isFinite(n) && Math.abs(n)<EPS;
};
const noQuantity = value => value == null || value === "" || zero(value);
const finalStatus = item => /^(shipped|shipping|arrived|delivered|received|archive|archived)$/.test(key(item?.status));
const received = item => item?.receivedQty ?? item?.quantityReceived ?? item?.quantity_received_by_operations;
const delivered = item => item?.deliveredQty ?? item?.quantityDelivered ?? item?.quantity_delivered;

// Cancellation of a not-yet-received component on a fulfilled request is a
// signed quantity-to-zero amendment, not a physical deletion of an order row.
// The database rechecks the authoritative prepared/received floor under lock.
export function canCancelPostReceiptComponent(item) {
  const quantity=number(item?.quantity ?? item?.requestedQty ?? item?.quantityRequested);
  return Boolean(item && String(item.id ?? "").trim() && !item._isNew && !finalStatus(item)
    && !(Number(item._displaySourceCount || 0)>1) && Number.isFinite(quantity) && quantity>0
    && noQuantity(received(item)) && noQuantity(delivered(item)));
}

export function cancellationAmendmentLine(deletion, persistedItem) {
  if (!canCancelPostReceiptComponent(persistedItem)
    || String(deletion?.id ?? "") !== String(persistedItem.id ?? "")
    || deletion?.sourceSpecific === true || Number(deletion?.sourceCount || 0)>1) {
    throw new Error("Only an unreceived component can be removed. Reopen the order and check its quantities.");
  }
  return {id:String(persistedItem.id),requestedQty:0,
    expectedRequestedQty:Number(persistedItem.quantity ?? persistedItem.requestedQty ?? persistedItem.quantityRequested)};
}

// Keep the row ID in the complete order (scope, signatures, receipts and
// history); omit only an explicitly zeroed, unfulfilled line from the visible
// Operations component list. Never hide a received/delivered or rejected line.
export function isCancelledRequestComponent(item) {
  return key(item?.orderType ?? item?.order_type)==="requestproducts"
    && !finalStatus(item)
    && key(item?.svApproval ?? item?.sv_approval)==="approved"
    && key(item?.operationsApproval ?? item?.operations_approval)!=="rejected"
    && !String(item?.rejectedReason ?? item?.rejected_reason ?? "").trim()
    && zero(item?.quantityRequested ?? item?.quantity_requested)
    && zero(item?.quantity ?? item?.requestedQty ?? item?.quantityRequested)
    && zero(item?.quantityRemaining ?? item?.remainingQty ?? item?.quantity_remaining)
    && noQuantity(received(item)) && noQuantity(delivered(item));
}
