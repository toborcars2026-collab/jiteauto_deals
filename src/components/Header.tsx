import React, { useState, useRef, useEffect } from 'react';
import {
  Menu,
  X,
  Phone,
  Car,
  Search,
  Share2,
  HelpCircle,
  UserCheck,
  MessageSquare,
  ShieldCheck,
  Star,
  Home,
  ChevronDown,
  MessageCircleQuestion,
} from 'lucide-react';
import { NavigationTab, BusinessSettings } from '../types';
import {
  getBusinessPhoneDisplay,
  getBusinessPhoneCallUrl,
} from '../utils';

interface HeaderProps {
  currentTab: NavigationTab;
  setCurrentTab: (tab: NavigationTab) => void;
  onOpenConsultation: () => void;
  businessSettings?: BusinessSettings;
}

const TAB_PATH_MAP: Record<NavigationTab, string> = {
  home: '/',
  browse: '/browse',
  'find-car': '/find-car',
  'source-car': '/source-car',
  'why-jite': '/why-jite',
  'how-it-works': '/how-it-works',
  reviews: '/reviews',
  faq: '/faq',
  about: '/about',
  admin: '/admin',
};

export default function Header({
  currentTab,
  setCurrentTab,
  onOpenConsultation,
  businessSettings,
}: HeaderProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isSourcingMenuOpen, setIsSourcingMenuOpen] = useState(false);
  const sourcingMenuRef = useRef<HTMLDivElement>(null);

  const phoneDisplay = getBusinessPhoneDisplay(businessSettings);
  const phoneCallUrl = getBusinessPhoneCallUrl(businessSettings);

  const sourcingItems: { id: NavigationTab; label: string; description: string; icon: any }[] = [
    {
      id: 'find-car',
      label: 'Find My Car',
      description: 'Request off-website custom vehicle sourcing',
      icon: Search,
    },
    {
      id: 'source-car',
      label: 'Source a Car',
      description: 'Evaluate or verify a car you found elsewhere',
      icon: Share2,
    },
  ];

  const primaryDesktopItems: { id: NavigationTab; label: string }[] = [
    { id: 'why-jite', label: 'Why Jite' },
    { id: 'how-it-works', label: 'How It Works' },
    { id: 'reviews', label: 'Reviews' },
    { id: 'faq', label: 'FAQ' },
    { id: 'about', label: 'About' },
  ];

  const mobileMainItems: { id: NavigationTab; label: string; icon: any }[] = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'browse', label: 'Inventory', icon: Car },
    { id: 'find-car', label: 'Find My Car', icon: Search },
    { id: 'source-car', label: 'Source a Car', icon: Share2 },
  ];

  const mobileInfoItems: { id: NavigationTab; label: string; icon: any }[] = [
    { id: 'why-jite', label: 'Why Jite Auto Deals', icon: ShieldCheck },
    { id: 'how-it-works', label: 'How It Works', icon: HelpCircle },
    { id: 'reviews', label: 'Google Reviews', icon: Star },
    { id: 'faq', label: 'FAQ', icon: MessageCircleQuestion },
    { id: 'about', label: 'About Tobor Jite', icon: UserCheck },
  ];

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (sourcingMenuRef.current && !sourcingMenuRef.current.contains(e.target as Node)) {
        setIsSourcingMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsSourcingMenuOpen(false);
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const handlePrefetchTab = (tabId: NavigationTab) => {
    if (tabId === 'browse') import('./BrowseCarsPage').catch(() => {});
    else if (tabId === 'find-car') import('./FindMyCarPage').catch(() => {});
    else if (tabId === 'source-car') import('./SourceCarPage').catch(() => {});
    else if (tabId === 'why-jite') import('./WhyJitePage').catch(() => {});
    else if (tabId === 'how-it-works') import('./HowItWorksPage').catch(() => {});
    else if (tabId === 'reviews') import('./ReviewsPage').catch(() => {});
    else if (tabId === 'faq') import('./FaqPage').catch(() => {});
    else if (tabId === 'about') import('./AboutPage').catch(() => {});
  };

  const handlePrefetchConsultant = () => {
    import('./ConsultantModal').catch(() => {});
  };

  const handleNavClick = (tabId: NavigationTab, e?: React.MouseEvent) => {
    if (e && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
    if (e) e.preventDefault();
    setCurrentTab(tabId);
    setIsOpen(false);
    setIsSourcingMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const isSourcingActive = currentTab === 'find-car' || currentTab === 'source-car';

  return (
    <header
      id="site_header"
      className="sticky top-0 z-50 w-full bg-slate-950/95 text-white border-b border-slate-800/80 backdrop-blur-md"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="flex h-16 items-center justify-between gap-4 lg:gap-6">
          {/* Zone 1: Brand wordmark linking directly to Home */}
          <a
            href="/"
            onClick={(e) => handleNavClick('home', e)}
            className="font-display font-extrabold text-xl tracking-tight text-white whitespace-nowrap shrink-0 select-none"
          >
            Jite Auto <span className="text-amber-400">Deals</span>
          </a>

          {/* Zone 2: Multi-page desktop navigation */}
          <nav className="hidden lg:flex items-center gap-5 xl:gap-6" aria-label="Primary navigation">
            <a
              href="/"
              id="nav_link_home"
              onClick={(e) => handleNavClick('home', e)}
              className={`relative py-2 text-[13px] xl:text-sm font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 ${
                currentTab === 'home' ? 'text-white font-semibold' : 'text-slate-300 hover:text-white'
              }`}
            >
              <span>Home</span>
              <span
                aria-hidden="true"
                className={`absolute left-0 right-0 bottom-0 h-[2px] bg-amber-500 transition-transform duration-200 origin-left ${
                  currentTab === 'home' ? 'scale-x-100' : 'scale-x-0'
                }`}
              />
            </a>

            <a
              href="/browse"
              id="nav_link_browse"
              onClick={(e) => handleNavClick('browse', e)}
              onMouseEnter={() => handlePrefetchTab('browse')}
              onTouchStart={() => handlePrefetchTab('browse')}
              className={`relative py-2 text-[13px] xl:text-sm font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 ${
                currentTab === 'browse' ? 'text-white font-semibold' : 'text-slate-300 hover:text-white'
              }`}
            >
              <span>Inventory</span>
              <span
                aria-hidden="true"
                className={`absolute left-0 right-0 bottom-0 h-[2px] bg-amber-500 transition-transform duration-200 origin-left ${
                  currentTab === 'browse' ? 'scale-x-100' : 'scale-x-0'
                }`}
              />
            </a>

            {/* Sourcing Dropdown: Find My Car & Source a Car */}
            <div
              ref={sourcingMenuRef}
              className="relative"
              onMouseEnter={() => {
                setIsSourcingMenuOpen(true);
                handlePrefetchTab('find-car');
                handlePrefetchTab('source-car');
              }}
              onMouseLeave={() => setIsSourcingMenuOpen(false)}
            >
              <button
                type="button"
                id="nav_menu_sourcing"
                aria-expanded={isSourcingMenuOpen}
                aria-haspopup="true"
                onClick={() => setIsSourcingMenuOpen((prev) => !prev)}
                className={`relative inline-flex items-center gap-1 py-2 text-[13px] xl:text-sm font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 ${
                  isSourcingActive ? 'text-white font-semibold' : 'text-slate-300 hover:text-white'
                }`}
              >
                <span>Sourcing</span>
                <ChevronDown
                  size={14}
                  className={`transition-transform duration-150 ${isSourcingMenuOpen ? 'rotate-180' : ''}`}
                />
                <span
                  aria-hidden="true"
                  className={`absolute left-0 right-0 bottom-0 h-[2px] bg-amber-500 transition-transform duration-200 origin-left ${
                    isSourcingActive ? 'scale-x-100' : 'scale-x-0'
                  }`}
                />
              </button>

              {isSourcingMenuOpen && (
                <div className="absolute left-0 top-full pt-2 w-72 z-50">
                  <div className="rounded-xl bg-slate-900 border border-slate-800 shadow-2xl p-1.5 space-y-0.5">
                    {sourcingItems.map((sub) => {
                      const SubIcon = sub.icon;
                      const isSubActive = currentTab === sub.id;
                      return (
                        <a
                          key={sub.id}
                          href={TAB_PATH_MAP[sub.id]}
                          id={`nav_link_${sub.id}`}
                          onClick={(e) => handleNavClick(sub.id, e)}
                          onMouseEnter={() => handlePrefetchTab(sub.id)}
                          className={`flex items-start gap-3 p-3 rounded-lg transition-colors ${
                            isSubActive
                              ? 'bg-slate-800 text-amber-400'
                              : 'text-slate-200 hover:bg-slate-800/80 hover:text-white'
                          }`}
                        >
                          <SubIcon size={16} className="text-amber-400 shrink-0 mt-0.5" />
                          <div>
                            <div className="text-xs font-semibold leading-none">{sub.label}</div>
                            <div className="text-[11px] text-slate-400 mt-1.5 leading-snug">
                              {sub.description}
                            </div>
                          </div>
                        </a>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {primaryDesktopItems.map((item) => {
              const isActive = currentTab === item.id;
              return (
                <a
                  key={item.id}
                  href={TAB_PATH_MAP[item.id]}
                  id={`nav_link_${item.id}`}
                  onClick={(e) => handleNavClick(item.id, e)}
                  onMouseEnter={() => handlePrefetchTab(item.id)}
                  onTouchStart={() => handlePrefetchTab(item.id)}
                  className={`relative py-2 text-[13px] xl:text-sm font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'text-white font-semibold'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <span>{item.label}</span>
                  <span
                    aria-hidden="true"
                    className={`absolute left-0 right-0 bottom-0 h-[2px] bg-amber-500 transition-transform duration-200 origin-left ${
                      isActive ? 'scale-x-100' : 'scale-x-0'
                    }`}
                  />
                </a>
              );
            })}
          </nav>

          {/* Zone 3: Primary action button */}
          <div className="hidden lg:flex items-center shrink-0">
            <button
              type="button"
              id="header_btn_consultant"
              onClick={onOpenConsultation}
              onMouseEnter={handlePrefetchConsultant}
              onTouchStart={handlePrefetchConsultant}
              className="inline-flex items-center gap-2 bg-amber-500 hover:bg-amber-400 active:scale-[0.98] text-slate-950 px-4 py-2.5 min-h-[40px] rounded-lg text-xs font-bold transition-colors duration-150 cursor-pointer select-none whitespace-nowrap shrink-0"
            >
              <MessageSquare size={14} />
              <span>Talk to a Consultant</span>
            </button>
          </div>

          {/* Mobile Controls (>= 44px touch targets) */}
          <div className="flex lg:hidden items-center gap-1.5 shrink-0">
            <a
              href={phoneCallUrl}
              id="header_mobile_quick_call"
              className="flex items-center justify-center w-11 h-11 rounded-lg bg-slate-900 border border-slate-800 text-amber-400 active:scale-95 transition-transform"
              title={`Call ${phoneDisplay}`}
              aria-label="Call Jite Auto Deals"
            >
              <Phone size={16} />
            </a>

            <button
              type="button"
              id="mobile_btn_talk_consultant_quick"
              onClick={onOpenConsultation}
              onTouchStart={handlePrefetchConsultant}
              aria-label="Talk to a Jite Auto Deals consultant"
              className="flex items-center gap-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 px-3 min-h-[44px] rounded-lg text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <MessageSquare size={14} />
              <span>Consult</span>
            </button>

            <button
              type="button"
              id="mobile_menu_toggle"
              onClick={() => setIsOpen(!isOpen)}
              className="inline-flex items-center justify-center rounded-lg w-11 h-11 text-slate-300 hover:bg-slate-900 hover:text-white focus:outline-none transition-colors cursor-pointer"
              aria-expanded={isOpen}
              aria-label="Toggle Navigation Menu"
            >
              {isOpen ? <X size={22} /> : <Menu size={22} />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Drawer Menu */}
      {isOpen && (
        <div className="lg:hidden bg-slate-950 border-t border-slate-800 px-4 pt-4 pb-6 space-y-4 shadow-2xl max-h-[82vh] overflow-y-auto">
          <div className="space-y-1">
            <p className="px-3 text-[10px] font-mono uppercase tracking-[0.18em] text-slate-400 font-semibold">
              Vehicles &amp; Sourcing
            </p>
            {mobileMainItems.map((item) => {
              const Icon = item.icon;
              const isActive = currentTab === item.id;
              return (
                <a
                  key={item.id}
                  href={TAB_PATH_MAP[item.id]}
                  id={`mobile_nav_${item.id}`}
                  onClick={(e) => handleNavClick(item.id, e)}
                  onMouseEnter={() => handlePrefetchTab(item.id)}
                  onTouchStart={() => handlePrefetchTab(item.id)}
                  className={`flex w-full items-center gap-3 px-4 min-h-[44px] rounded-xl text-sm font-bold transition-all cursor-pointer ${
                    isActive
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                  }`}
                >
                  <Icon size={18} className={isActive ? 'text-slate-950' : 'text-amber-400'} />
                  <span>{item.label}</span>
                </a>
              );
            })}
          </div>

          <div className="space-y-1 pt-2 border-t border-slate-800/80">
            <p className="px-3 text-[10px] font-mono uppercase tracking-[0.18em] text-slate-400 font-semibold">
              Consultancy &amp; Information
            </p>
            {mobileInfoItems.map((item) => {
              const Icon = item.icon;
              const isActive = currentTab === item.id;
              return (
                <a
                  key={item.id}
                  href={TAB_PATH_MAP[item.id]}
                  id={`mobile_nav_${item.id}`}
                  onClick={(e) => handleNavClick(item.id, e)}
                  onMouseEnter={() => handlePrefetchTab(item.id)}
                  onTouchStart={() => handlePrefetchTab(item.id)}
                  className={`flex w-full items-center gap-3 px-4 min-h-[44px] rounded-xl text-sm font-bold transition-all cursor-pointer ${
                    isActive
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                  }`}
                >
                  <Icon size={18} className={isActive ? 'text-slate-950' : 'text-amber-400'} />
                  <span>{item.label}</span>
                </a>
              );
            })}
          </div>

          <div className="pt-4 border-t border-slate-800/80 space-y-2.5">
            <button
              type="button"
              id="mobile_drawer_btn_consultant"
              onClick={() => {
                setIsOpen(false);
                onOpenConsultation();
              }}
              onMouseEnter={handlePrefetchConsultant}
              onTouchStart={handlePrefetchConsultant}
              className="flex w-full items-center justify-center gap-2 min-h-[44px] py-3 bg-amber-500 hover:bg-amber-400 text-slate-950 text-sm font-extrabold rounded-xl cursor-pointer"
            >
              <MessageSquare size={16} />
              <span>Talk to a Consultant</span>
            </button>

            <a
              href={phoneCallUrl}
              id="mobile_drawer_call_btn"
              onClick={() => setIsOpen(false)}
              className="flex items-center justify-center gap-2.5 w-full min-h-[44px] py-3 rounded-xl border border-slate-800 bg-slate-900 text-white font-mono text-sm font-bold transition-all"
            >
              <Phone size={16} className="text-amber-400" />
              <span>Call: {phoneDisplay}</span>
            </a>
          </div>
        </div>
      )}
    </header>
  );
}
