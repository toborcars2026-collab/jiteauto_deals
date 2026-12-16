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
    <section id="how_can_we_help_section" className="py-16 sm:py-20 bg-white border-b border-slate-100">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <Reveal>
          <div className="text-center max-w-3xl mx-auto space-y-3">
            <p className="text-xs font-mono font-bold uppercase tracking-[0.18em] text-amber-700">
              {eyebrow}
            </p>
            <h2 className="font-display text-2xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-slate-950">
              {headline}
            </h2>
            <p className="text-slate-600 text-sm sm:text-base font-light leading-relaxed">
              {subheadline}
            </p>
          </div>
        </Reveal>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 sm:gap-8 mt-12">
          {services.map((service, idx) => {
            const Icon = service.icon;
            return (
              <Reveal key={service.id} delay={idx * 0.06}>
                <div className="h-full flex flex-col justify-between rounded-3xl p-7 sm:p-8 bg-slate-50 border border-slate-200 hover:border-amber-400 hover:bg-white hover:shadow-xl transition-all duration-300 group">
                  <div>
                    <div className="flex items-center justify-between">
                      <div className="w-12 h-12 rounded-2xl flex items-center justify-center bg-amber-500/10 text-amber-700 group-hover:bg-amber-500 group-hover:text-slate-950 transition-colors">
                        <Icon size={24} className="stroke-[2.2]" />
                      </div>
                      <span className="font-mono text-2xl font-black text-slate-300 group-hover:text-amber-500/50 transition-colors tabular-nums">
                        {service.number}
                      </span>
                    </div>

                    <h3 className="mt-6 font-display text-xl font-bold tracking-tight text-slate-950">
                      {service.title}
                    </h3>

                    <p className="mt-3 text-sm text-slate-600 leading-relaxed font-light">
                      {service.description}
                    </p>
                  </div>

                  <div className="mt-8 pt-6 border-t border-slate-200">
                    <button
                      type="button"
                      id={`service_cta_${service.id}`}
                      onClick={service.action}
                      className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 py-3 px-5 rounded-xl font-bold text-sm bg-slate-900 hover:bg-amber-500 text-white hover:text-slate-950 transition-all active:scale-95 cursor-pointer shadow-sm select-none"
                    >
                      <span>{service.cta}</span>
                      <ArrowRight size={16} />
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
