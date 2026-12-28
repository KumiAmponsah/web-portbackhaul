import { AlertTriangle, ArrowRight, BadgeDollarSign, Bell, MapPin, Smartphone, Truck } from "lucide-react";
import { Link } from "react-router-dom";

import { CallToAction, FeatureCard, Section, SectionHeading } from "@/components/public/marketing";
import { Seo } from "@/components/Seo";
import { Button } from "@/components/ui/button";

export default function TruckDrivers() {
  return (
    <>
      <Seo
        title="Truck Drivers | Find Cargo & Set Your Price | PortBackhaul"
        description="Truck drivers find cargo from Ghana's ports, send their own transport price, run the trip in the app and get paid by mobile money after delivery."
        path="/truck-drivers"
      />

      <Section tone="navy">
        <p className="mb-3 text-[11px] font-bold uppercase tracking-[0.14em] text-accent">For truck drivers</p>
        <h1 className="max-w-3xl text-4xl font-extrabold leading-tight tracking-tight text-white sm:text-5xl">
          Find cargo and set your own price
        </h1>
        <p className="mt-6 max-w-2xl text-lg leading-relaxed text-white/70">
          See jobs that fit your truck, send the price you want to charge, and get paid by mobile money once delivery is
          confirmed.
        </p>
        <div className="mt-9 flex flex-wrap gap-3">
          <Button asChild size="lg" className="bg-accent text-white hover:bg-accent/90">
            <Link to="/register?role=DRIVER">
              Register as a driver
              <ArrowRight className="ml-2 h-4 w-4" />
            </Link>
          </Button>
          <Button asChild size="lg" variant="outline" className="border-white/25 bg-transparent text-white hover:bg-white/10 hover:text-white">
            <Link to="/how-it-works">How it works</Link>
          </Button>
        </div>
      </Section>

      <Section>
        <SectionHeading eyebrow="How it works for drivers" title="Less waiting at the port, more paid trips" />
        <div className="mt-12 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          <FeatureCard icon={Truck} title="Add your truck">
            Register your licence and truck once. After approval, jobs that match your truck type and capacity show up.
          </FeatureCard>
          <FeatureCard icon={BadgeDollarSign} title="You charge the fee">
            Send your price for any job. If the clearing agent accepts it, the trip is yours. Change or withdraw your price any
            time before then.
          </FeatureCard>
          <FeatureCard icon={Bell} title="Jobs come to you">
            Switch on "Available for cargo" and you are notified when matching cargo is posted.
          </FeatureCard>
          <FeatureCard icon={MapPin} title="Simple trip steps">
            Arrived, loaded, start trip, arrived at destination. Share your location so the clearing agent and the cargo owner can follow the
            cargo.
          </FeatureCard>
          <FeatureCard icon={AlertTriangle} title="Report problems in one tap">
            Breakdown, flat tyre, checkpoint or route change: tell the agent, the owner and our team at once, so no one thinks the
            cargo is being diverted.
          </FeatureCard>
          <FeatureCard icon={Smartphone} title="Paid by mobile money or cash">
            You see who pays, and how, before you send a price. Mobile money is released to your MoMo number after delivery
            is confirmed. Cash is handed to you, and you confirm it in the app.
          </FeatureCard>
        </div>
      </Section>

      <CallToAction
        title="Put your truck to work"
        description="Register, upload your licence and truck papers, and start sending prices once approved."
        primaryLabel="Register as a driver"
        primaryTo="/register?role=DRIVER"
        secondaryLabel="Contact us"
        secondaryTo="/contact"
      />
    </>
  );
}
