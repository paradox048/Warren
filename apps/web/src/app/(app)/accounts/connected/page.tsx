import { Suspense } from "react";
import { BrokerageReturn } from "@/components/brokerage-return";

/** Where the brokerage's own sign-in sends the browser back to. */
export default function ConnectedPage() {
  return (
    <Suspense fallback={null}>
      <BrokerageReturn />
    </Suspense>
  );
}
