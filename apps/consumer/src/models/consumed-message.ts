import type { PriceEvent } from "@stock-platform/types";

export type ConsumedMessage = {
  /** Copied from the Kafka record key set by the ingestor. */
  idempotencyKey: string;
};

/** A decoded, validated record of a batch, with the offset to resolve once it is applied. */
export type ConsumedTick = ConsumedMessage & {
  event: PriceEvent;
  offset: string;
};
