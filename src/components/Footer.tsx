import React from 'react';
import { Phone, MessageSquare, Shield, Lock, MapPin, Mail, ExternalLink } from 'lucide-react';
import { NavigationTab, BusinessSettings, WebsiteContent } from '../types';
import {
  getBusinessPhoneDisplay,
  getBusinessPhoneCallUrl,
  getWhatsAppLink,
  getGeneralConsultationMessage,
  getGoogleBusinessProfileUrl,
} from '../utils';

interface FooterProps {
  onNavigate: (tab: NavigationTab) => void;
  onOpenConsultation: () => void;
  businessSettings?: BusinessSettings;
  websiteContent?: WebsiteContent;
}

export default function Footer({
  onNavigate,
  onOpenConsultation,
  businessSettings,
  websiteContent,
}: FooterProps) {
  const phoneDisplay = getBusinessPhoneDisplay(businessSettings);
  const phoneCallUrl = getBusinessPhoneCallUrl(businessSettings);
  const whatsappUrl = getWhatsAppLink(getGeneralConsultationMessage(), businessSettings?.whatsAppNumber);
  const googleProfileUrl = getGoogleBusinessProfileUrl(businessSettings);
  const businessEmail = businessSettings?.email?.trim() || 'toborcars2026@gmail.com';
  const brandSummary =
    websiteContent?.headerFooter?.footerBrandSummary ||
    'A Nigerian vehicle consultancy helping customers find, source, inspect and purchase vehicles through trusted dealership partners.';
  const socialLinks = [
    { label: 'Instagram', url: businessSettings?.instagramUrl },
    { label: 'TikTok', url: businessSettings?.tikTokUrl },
    { label: 'Facebook', url: businessSettings?.facebookUrl },
  ].filter((item): item is { label: string; url: string } => Boolean(item.url && /^https?:\/\//i.test(item.url.trim())));

  return (
    <footer id="site_footer" className="cv-auto bg-slate-950 text-white border-t border-slate-800">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-12 lg:py-16">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-12 gap-10">
          {/* Brand & Consultancy Identity */}
          <div className="lg:col-span-4 space-y-4">
            <div className="flex flex-col">
              <span className="font-display font-black text-2xl tracking-tight text-white">
                {businessSettings?.businessName || (
                  <>
                    Jite Auto <span className="text-amber-400">Deals</span>
                  </>
                )}
              </span>
              <span className="text-xs font-mono tracking-widest text-slate-400 uppercase mt-1">
                {businessSettings?.brandTagline || 'Your Trusted Vehicle Consultant.'}
              </span>
            </div>

            <p className="text-slate-400 text-xs sm:text-sm font-light leading-relaxed max-w-sm">
              {brandSummary}
            </p>

            <p className="text-xs font-mono text-slate-400">
              Official Website:{' '}
              <a
                href="https://jiteautodeals.com.ng"
                className="text-slate-200 hover:text-amber-400 transition-colors"
              >
                https://jiteautodeals.com.ng
              </a>
            </p>

            <div className="pt-1 flex flex-wrap items-center gap-x-4 gap-y-2">
              <a
                href={googleProfileUrl}
                target="_blank"
                rel="noopener noreferrer"
                id="footer_google_reviews_link"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-400 hover:text-amber-300 transition-colors"
              >
                <span>Verified Google Business Profile &amp; Reviews</span>
                <ExternalLink size={12} />
              </a>

              {socialLinks.map((social) => (
                <a
                  key={social.label}
                  href={social.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-slate-400 hover:text-amber-400 transition-colors"
                >
                  {social.label}
                </a>
              ))}
            </div>
          </div>

          {/* Navigation Links */}
          <div className="lg:col-span-4 grid grid-cols-1 sm:grid-cols-2 gap-6">
            <div className="space-y-3">
              <h2 className="text-xs font-mono font-bold uppercase tracking-wider text-slate-300">
                Vehicles &amp; Sourcing
              </h2>
              <ul className="space-y-2 text-xs sm:text-sm text-slate-400">
                <li>
                  <a
                    href="/"
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigate('home');
                    }}
                    className="hover:text-amber-400 transition-colors cursor-pointer"
                  >
                    Home
                  </a>
                </li>
                <li>
                  <a
                    href="/browse"
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigate('browse');
                    }}
                    className="hover:text-amber-400 transition-colors cursor-pointer"
                  >
                    Browse Available Vehicles
                  </a>
                </li>
                <li>
                  <a
                    href="/find-car"
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigate('find-car');
                    }}
                    className="hover:text-amber-400 transition-colors cursor-pointer"
                  >
                    Find Me a Vehicle
                  </a>
                </li>
                <li>
                  <a
                    href="/source-car"
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigate('source-car');
                    }}
                    className="hover:text-amber-400 transition-colors cursor-pointer"
                  >
                    Source a Car
                  </a>
                </li>
              </ul>
            </div>

            <div className="space-y-3">
              <h2 className="text-xs font-mono font-bold uppercase tracking-wider text-slate-300">
                Consultancy &amp; Info
              </h2>
              <ul className="space-y-2 text-xs sm:text-sm text-slate-400">
                <li>
                  <a
                    href="/why-jite"
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigate('why-jite');
                    }}
                    className="hover:text-amber-400 transition-colors cursor-pointer"
                  >
                    Why Jite Auto Deals
                  </a>
                </li>
                <li>
                  <a
                    href="/how-it-works"
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigate('how-it-works');
                    }}
                    className="hover:text-amber-400 transition-colors cursor-pointer"
                  >
                    How It Works &amp; Finance
                  </a>
                </li>
                <li>
                  <a
                    href="/reviews"
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigate('reviews');
                    }}
                    className="hover:text-amber-400 transition-colors cursor-pointer"
                  >
                    Google Reviews
                  </a>
                </li>
                <li>
                  <a
                    href="/faq"
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigate('faq');
                    }}
                    className="hover:text-amber-400 transition-colors cursor-pointer"
                  >
                    Frequently Asked Questions
                  </a>
                </li>
                <li>
                  <a
                    href="/about"
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigate('about');
                    }}
                    className="hover:text-amber-400 transition-colors cursor-pointer"
                  >
                    About Tobor Jite
                  </a>
                </li>
              </ul>
            </div>
          </div>

          {/* Contact & Consultation */}
          <div className="lg:col-span-4 space-y-4">
            <h2 className="text-xs font-mono font-bold uppercase tracking-wider text-slate-300">
              Official Contact & Advisory
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs text-slate-300">
              <div className="flex items-center gap-3">
                <div className="w-7 h-7 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center text-amber-400 shrink-0">
                  <Phone size={13} />
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block uppercase font-mono">Telephone</span>
                  <a
                    href={phoneCallUrl}
                    id="footer_call_link"
                    className="font-mono font-bold text-white hover:text-amber-400 transition-colors"
                    title={`Call Jite Auto Deals at +2348180823197 (${phoneDisplay})`}
                  >
                    +2348180823197
                  </a>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <div className="w-7 h-7 rounded-lg bg-emerald-950/40 border border-emerald-800/40 flex items-center justify-center text-emerald-400 shrink-0">
                  <MessageSquare size={13} />
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block uppercase font-mono">WhatsApp</span>
                  <a
                    href={whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    id="footer_whatsapp_link"
                    className="font-mono font-bold text-emerald-400 hover:text-emerald-300 transition-colors"
                    title="Chat on WhatsApp"
                  >
                    {businessSettings?.whatsAppNumber || phoneDisplay}
                  </a>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <div className="w-7 h-7 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center text-amber-400 shrink-0">
                  <Mail size={13} />
                </div>
                <div className="min-w-0">
                  <span className="text-[10px] text-slate-400 block uppercase font-mono">Email</span>
                  <a
                    href={`mailto:${businessEmail}`}
                    className="text-slate-200 hover:text-amber-400 transition-colors truncate block"
                  >
                    {businessEmail}
                  </a>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <div className="w-7 h-7 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center text-amber-400 shrink-0">
                  <MapPin size={13} />
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block uppercase font-mono">Coverage</span>
                  <span className="text-slate-200 font-medium">
                    {!businessSettings?.address ||
                    businessSettings.address.trim() === 'Lagos, Nigeria (Serving Clients Nationwide)'
                      ? 'Abuja, Nigeria (Nationwide)'
                      : businessSettings.address}
                  </span>
                </div>
              </div>
            </div>

            <div className="pt-2">
              <button
                type="button"
                id="footer_btn_consult"
                onClick={onOpenConsultation}
                className="inline-flex items-center gap-2 min-h-[44px] px-5 py-2.5 bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 rounded-xl text-xs font-bold shadow-sm transition-all cursor-pointer select-none"
              >
                <MessageSquare size={14} />
                <span>Request a Consultation</span>
              </button>
            </div>
          </div>
        </div>

        {/* Payment Policy Reassurance Strip */}
        <div className="mt-12 pt-6 border-t border-slate-900 flex items-start sm:items-center gap-3 text-[11px] text-slate-400 font-light">
          <Shield size={16} className="text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
          <p>
            <strong className="text-slate-200 font-medium">Direct Seller Settlement:</strong> Jite Auto Deals does not process vehicle payments online. Buyers inspect, test-drive, and satisfy themselves before completing payment directly with the appropriate seller.
          </p>
        </div>

        {/* Bottom Bar */}
        <div className="mt-8 pt-6 border-t border-slate-900 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-400">
          <p>
            {businessSettings?.footerText || `© ${new Date().getFullYear()} Jite Auto Deals. All rights reserved.`}
          </p>

          <div className="flex items-center gap-4">
            <a
              href="/about"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('about');
              }}
              className="hover:text-amber-400 transition-colors cursor-pointer"
            >
              Consultancy Standards
            </a>

            <span aria-hidden="true">·</span>

            <button
              type="button"
              id="footer_admin_lock_btn"
              onClick={() => onNavigate('admin')}
              className="inline-flex items-center gap-1.5 text-slate-400 hover:text-amber-400 transition-colors cursor-pointer text-[11px]"
              title="Restricted Staff & Consultant Access"
            >
              <Lock size={12} />
              <span>Admin Access</span>
            </button>
          </div>
        </div>
      </div>
    </footer>
  );
}
