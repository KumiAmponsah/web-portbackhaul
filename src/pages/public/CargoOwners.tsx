import { AlertTriangle, ArrowRight, MapPin, Package, Scale, ShieldCheck, Wallet } from "lucide-react";
import { Link } from "react-router-dom";

import { CallToAction, ComplianceNote, FeatureCard, Section, SectionHeading } from "@/components/public/marketing";
import { Seo } from "@/components/Seo";
import { Button } from "@/components/ui/button";

export default function CargoOwners() {
  return (
    <>
      <Seo
        title="Cargo Owners & Consignees | Book Verified Trucks | PortBackhaul"
        description="Importers and consignees book verified trucks for their goods from Tema and Takoradi, compare drivers' prices, pay by mobile money and follow the truck live."
        path="/cargo-owners"
      />

      <Section tone="navy">
        <p className="mb-3 text-[11px] font-bold uppercase tracking-[0.14em] text-accent">For cargo owners and consignees</p>
        <h1 className="max-w-3xl text-4xl font-extrabold leading-tight tracking-tight text-white sm:text-5xl">
          Book a verified truck for your goods
        </h1>
        <p className="mt-6 max-w-2xl text-lg leading-relaxed text-white/70">
          Tell us what you are moving and where. Verified drivers send their prices, you choose one, pay by mobile money
          and follow the truck until your goods arrive.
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
          description="Book the truck yourself, or send the cargo to your clearing agent and follow every step."
        />
        <div className="mt-12 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          <FeatureCard icon={Package} title="Book in a few minutes">
            Describe the goods, pick the pickup point and destination on the map, choose the truck type and pickup time.
          </FeatureCard>
          <FeatureCard icon={Scale} title="Drivers set the price">
            Matching verified drivers send their own transport prices. Compare price, truck and trip record, then accept
            the one you want.
          </FeatureCard>
          <FeatureCard icon={Wallet} title="Pay safely by mobile money">
            Pay with MTN MoMo, Telecel Cash or AirtelTigo Money. The money is released to the driver after delivery is
            confirmed with your code.
          </FeatureCard>
          <FeatureCard icon={MapPin} title="Follow the truck live">
            See where your goods are on the map with an estimated arrival time while the trip is under way.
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
        description="Register, upload your ID, and once approved you can book trucks for your goods."
        primaryLabel="Register as a cargo owner"
        primaryTo="/register?role=CARGO_OWNER"
        secondaryLabel="Contact us"
        secondaryTo="/contact"
      />
    </>
  );
}
