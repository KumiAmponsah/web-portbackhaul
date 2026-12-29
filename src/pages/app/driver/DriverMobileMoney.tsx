import { PageHeader } from "@/components/PageHeader";
import { Seo } from "@/components/Seo";
import { PayoutDetailsCard } from "@/components/app/PayoutDetailsCard";

export default function DriverMobileMoney() {
  return (
    <div className="mx-auto w-full max-w-[900px] animate-fade space-y-6">
      <Seo title="Mobile money · PortBackhaul" description="Where your money is sent." path="/app/driver/mobile-money" noIndex />
      <PageHeader
        eyebrow="Driver"
        title="Mobile money"
        subtitle="Your share of each job is sent to this number after delivery. Customers can't pay by mobile money until you add it."
      />
      <PayoutDetailsCard />
      <p className="text-sm text-muted-foreground">PortBackhaul never asks for your mobile money PIN.</p>
    </div>
  );
}
