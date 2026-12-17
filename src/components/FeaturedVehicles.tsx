import React, { useMemo } from 'react';
import { ArrowRight, Search } from 'lucide-react';
import { Vehicle, WebsiteContent } from '../types';
import VehicleCard from './VehicleCard';
import { isVehicleActive } from '../utils';
import Reveal from './Reveal';

interface FeaturedVehiclesProps {
  vehicles: Vehicle[];
  totalActiveCount?: number | null;
  websiteContent?: WebsiteContent;
  onViewDetails: (vehicle: Vehicle) => void;
  onBookInspection: (vehicle: Vehicle) => void;
  onViewAllCars?: () => void;
  onBrowseAll?: () => void;
  onFindMyCar?: () => void;
}

export default function FeaturedVehicles({
  vehicles,
  totalActiveCount,
  websiteContent,
  onViewDetails,
  onBookInspection,
  onViewAllCars,
  onBrowseAll,
  onFindMyCar,
}: FeaturedVehiclesProps) {
  const handleViewAll = onBrowseAll || onViewAllCars || (() => {});
  const sec = websiteContent?.sections;
  const eyebrow = sec?.featuredEyebrow || 'Partner Network Availability';
  const headline = sec?.featuredHeadline || 'Available Vehicles Across Trusted Sources';
  const subheadline =
    sec?.featuredSubheadline ||
    'Vehicles below are sourced through our trusted dealership partners and vehicle network. Buyers inspect, test-drive, and satisfy themselves before completing purchase with the appropriate seller.';

  const activeVehicles = useMemo(() => vehicles.filter((v) => isVehicleActive(v)), [vehicles]);
  const featuredList = useMemo(
    () => activeVehicles.filter((v) => v.status !== 'Sold').slice(0, 6),
    [activeVehicles]
  );
  const displayActiveCount =
    typeof totalActiveCount === 'number' && totalActiveCount > activeVehicles.length
      ? totalActiveCount
      : activeVehicles.length;

  return (
    <section id="featured_vehicles_section" className="py-18 sm:py-22 bg-slate-50 border-b border-slate-200/80">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <Reveal>
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-8 border-b border-slate-200">
            <div className="space-y-2 max-w-3xl">
              <p className="text-xs font-mono font-semibold uppercase tracking-[0.18em] text-amber-700">
                {eyebrow}
              </p>
              <h2 className="font-display text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-950">
                {headline}
              </h2>
              <p className="text-slate-600 text-sm sm:text-base font-light leading-relaxed">
                {subheadline}
              </p>
            </div>

            <button
              type="button"
              id="featured_btn_view_all_top"
              onClick={handleViewAll}
              className="inline-flex items-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-bold transition-all shadow-sm active:scale-95 cursor-pointer self-start md:self-auto whitespace-nowrap shrink-0"
            >
              <span>Browse All Available Vehicles</span>
              <ArrowRight size={16} className="text-amber-400" />
            </button>
          </div>
        </Reveal>

        {featuredList.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 sm:gap-8 mt-10">
            {featuredList.map((vehicle, idx) => (
              <Reveal key={vehicle.id} delay={idx < 3 ? 0 : 0.04}>
                <VehicleCard
                  vehicle={vehicle}
                  onViewDetails={onViewDetails}
                  onBookInspection={onBookInspection}
                  priority={idx < 2}
                />
              </Reveal>
            ))}
          </div>
        ) : (
          <div className="mt-10 p-8 sm:p-10 rounded-2xl bg-white border border-slate-200 text-center max-w-2xl mx-auto space-y-3">
            <h3 className="font-display text-xl font-bold text-slate-950">
              {sec?.featuredEmptyTitle || 'New Partner Vehicles Being Updated'}
            </h3>
            <p className="text-sm text-slate-600 font-light">
              {sec?.featuredEmptyMessage ||
                'Tell us your preferred vehicle, model year, and realistic budget—our consultancy desk sources options beyond what is currently displayed here.'}
            </p>
          </div>
        )}

        {/* Bottom Actions */}
        <div className="mt-12 flex flex-col sm:flex-row items-center justify-center gap-3 sm:gap-4">
          <button
            type="button"
            id="featured_btn_view_all_bottom"
            onClick={handleViewAll}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-3 min-h-[48px] px-8 py-3.5 bg-slate-950 hover:bg-amber-500 text-white hover:text-slate-950 font-bold rounded-2xl transition-all shadow-lg hover:shadow-xl active:scale-95 cursor-pointer group"
          >
            <span className="text-sm sm:text-base tabular-nums">
              Browse Available Vehicles ({displayActiveCount})
            </span>
            <ArrowRight size={18} className="text-amber-400 group-hover:text-slate-950 group-hover:translate-x-1 transition-all" />
          </button>

          {onFindMyCar && (
            <button
              type="button"
              id="featured_btn_find_my_car"
              onClick={onFindMyCar}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[48px] px-6 py-3.5 bg-white hover:bg-slate-100 text-slate-900 border border-slate-300 font-bold rounded-2xl text-sm transition-all cursor-pointer"
            >
              <Search size={16} className="text-amber-700" />
              <span>Can't Find Your Spec? Request Sourcing</span>
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
