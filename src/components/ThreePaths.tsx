import React from 'react';
import { Car, Search, Share2, ArrowRight } from 'lucide-react';
import { WebsiteContent } from '../types';
import Reveal from './Reveal';

interface ThreePathsProps {
  websiteContent?: WebsiteContent;
  onBrowse?: () => void;
  onBrowseCars?: () => void;
  onFindMyCar: () => void;
  onSourceCar: () => void;
}

export default function ThreePaths({
  websiteContent,
  onBrowse,
  onBrowseCars,
  onFindMyCar,
  onSourceCar,
}: ThreePathsProps) {
  const handleBrowse = onBrowseCars || onBrowse || (() => {});
  const sec = websiteContent?.sections;
  const eyebrow = sec?.threePathsEyebrow || 'Vehicle Consultancy Services';
  const headline = sec?.threePathsHeadline || 'What Jite Auto Deals Does For You';
  const subheadline =
    sec?.threePathsSubheadline ||
    'Explore vehicles currently available through our partner network, ask us to source a vehicle off-website, or have us help evaluate a car you spotted elsewhere.';

  const services = [
    {
      id: 'browse',
      icon: Car,
      number: '01',
      title: 'Browse Available Vehicles',
      description:
        'Review foreign used and Nigerian used vehicles currently available across our trusted partner dealerships and verified network.',
      cta: 'Browse Available Vehicles',
      action: handleBrowse,
    },
    {
      id: 'find',
      icon: Search,
      number: '02',
      title: 'Find Me a Vehicle (Off-Website Sourcing)',
      description:
        'Looking for a specific model, trim, or budget not currently listed here? Share your brief and we search across trusted dealers and private sources.',
      cta: 'Request Custom Sourcing',
      action: onFindMyCar,
    },
    {
      id: 'source',
      icon: Share2,
      number: '03',
      title: 'Source or Evaluate an External Listing',
      description:
        'Spotted a vehicle on Instagram, TikTok, Facebook, or another lot? Send us the details so we can help verify the source and arrange inspection.',
      cta: 'Evaluate a Listing',
      action: onSourceCar,
    },
  ];

  return (
    <section id="how_can_we_help_section" className="py-16 sm:py-20 lg:py-24 bg-white border-b border-slate-200/80">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <Reveal>
          <div className="max-w-2xl space-y-3">
            <p className="text-[11px] font-mono font-semibold uppercase tracking-[0.2em] text-amber-700">
              {eyebrow}
            </p>
            <h2 className="font-display text-2xl sm:text-3xl lg:text-[2.25rem] font-extrabold tracking-tight text-slate-950 leading-tight">
              {headline}
            </h2>
            <p className="text-slate-600 text-sm sm:text-base leading-relaxed">
              {subheadline}
            </p>
          </div>
        </Reveal>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-px bg-slate-200 border border-slate-200 rounded-xl overflow-hidden mt-12">
          {services.map((service, idx) => {
            const Icon = service.icon;
            return (
              <Reveal key={service.id} delay={idx * 0.05} className="h-full bg-white">
                <div className="h-full flex flex-col justify-between p-7 sm:p-8 bg-white hover:bg-slate-50/70 transition-colors duration-200 group">
                  <div>
                    <div className="flex items-center justify-between pb-5 border-b border-slate-100">
                      <span className="font-mono text-xs font-bold tracking-[0.14em] text-amber-700 tabular-nums">
                        {service.number}
                      </span>
                      <Icon size={18} className="text-slate-400 group-hover:text-amber-600 transition-colors stroke-[1.9]" />
                    </div>

                    <h3 className="mt-6 font-display text-lg sm:text-xl font-bold tracking-tight text-slate-950 leading-snug">
                      {service.title}
                    </h3>

                    <p className="mt-3 text-sm text-slate-600 leading-relaxed">
                      {service.description}
                    </p>
                  </div>

                  <div className="mt-8 pt-4">
                    <button
                      type="button"
                      id={`service_cta_${service.id}`}
                      onClick={service.action}
                      className="inline-flex items-center gap-2 min-h-[44px] py-2 text-sm font-semibold text-slate-950 hover:text-amber-700 transition-colors cursor-pointer select-none group/btn"
                    >
                      <span>{service.cta}</span>
                      <ArrowRight size={15} className="text-amber-600 group-hover/btn:translate-x-1 transition-transform" />
                    </button>
                  </div>
                </div>
              </Reveal>
            );
          })}
        </div>
      </div>
    </section>
  );
}
