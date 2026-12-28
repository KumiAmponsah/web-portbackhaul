import { AlertTriangle, ArrowRight, MapPin, Package, ShieldCheck, UserCheck, Wallet } from "lucide-react";
import { Link } from "react-router-dom";

import { CallToAction, ComplianceNote, FeatureCard, Section, SectionHeading } from "@/components/public/marketing";
import { Seo } from "@/components/Seo";
import { Button } from "@/components/ui/button";

export default function CargoOwners() {
  return (
    <>
      <Seo
        title="Cargo Owners & Consignees | Track Your Goods | PortBackhaul"
        description="Importers and consignees follow their goods from Tema and Takoradi to the destination: see the driver, the truck and the live position, and get told about every stop."
        path="/cargo-owners"
      />

      <Section tone="navy">
        <p className="mb-3 text-[11px] font-bold uppercase tracking-[0.14em] text-accent">For cargo owners and consignees</p>
        <h1 className="max-w-3xl text-4xl font-extrabold leading-tight tracking-tight text-white sm:text-5xl">
          Know where your goods are, from port to door
        </h1>
        <p className="mt-6 max-w-2xl text-lg leading-relaxed text-white/70">
          Your clearing agent requests the truck and shares tracking with you. You see the driver, the truck and the live map
          until your goods arrive, so nobody can divert them without you knowing.
        </p>
        <div className="mt-9 flex flex-wrap gap-3">
          <Button asChild size="lg" className="bg-accent text-white hover:bg-accent/90">
            <Link to="/register?role=CARGO_OWNER">
              Register as a cargo owner
              <ArrowRight className="ml-2 h-4 w-4" />
            </Link>
          </Button>
          <Button asChild size="lg" variant="outline" className="border-white/25 bg-transparent text-white hover:bg-white/10 hover:text-white">
            <Link to="/how-it-works">How it works</Link>
          </Button>
        </div>
      </Section>

      <Section>
        <SectionHeading
          eyebrow="What you can do"
          title="From the port gate to your warehouse"
          description="You see what your clearing agent sees, from the moment a driver is booked."
        />
        <div className="mt-12 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          <FeatureCard icon={Package} title="Start with your agent">
            Your clearing agent adds your email address to the cargo. You can also send new cargo to your agent from the app.
          </FeatureCard>
          <FeatureCard icon={UserCheck} title="Know who has your goods">
            See the driver's name and phone number and the truck's registration number, and call the driver when you need
            to.
          </FeatureCard>
          <FeatureCard icon={Wallet} title="Pay only if it is agreed">
            Your agent states who pays the driver: the agent or you, never both. If it is you, pay by mobile money or in
            cash.
          </FeatureCard>
          <FeatureCard icon={MapPin} title="Follow the truck live">
            See where your goods are on the map with an estimated arrival time while the trip is under way, from pickup to delivery.
          </FeatureCard>
          <FeatureCard icon={AlertTriangle} title="Told about every stop">
            If the truck breaks down, is held at a checkpoint or must change route, the driver reports it in the app and
            you are told at once, with the location.
          </FeatureCard>
          <FeatureCard icon={ShieldCheck} title="Only checked drivers and trucks">
            Drivers, their licences and their trucks are reviewed by our team before they can take any job.
          </FeatureCard>
        </div>
      </Section>

      <ComplianceNote />

      <CallToAction
        title="Move your next consignment with PortBackhaul"
        description="Register, upload your ID, and once approved the cargo your agent shares shows on your home page."
        primaryLabel="Register as a cargo owner"
        primaryTo="/register?role=CARGO_OWNER"
        secondaryLabel="Contact us"
        secondaryTo="/contact"
      />
    </>
  );
}
