import type { AuthUser, CampusAvailability, CampusModule, Role } from "@instiora/shared";
import { BriefcaseBusiness, CalendarDays, ChevronRight, GraduationCap, Menu, Settings, Sparkles, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import type { Portal } from "./auth-api";
import { AccountChip, AccountMenu } from "./workspace-account";

export interface PortalPageProps {
  user: AuthUser;
  instituteName: string;
}

export interface PortalPage {
  path: string;
  label: string;
  icon: LucideIcon;
  Component: ComponentType<PortalPageProps>;
  roles?: readonly Role[];
  Shortcut?: ComponentType<PortalPageProps>;
  module?: CampusModule;
}

export function portalTitle(portal: Portal) {
  return portal === "student" ? "Student Portal" : "Staff Portal";
}

export function BrandMark({ tileOnly = false }: { tileOnly?: boolean }) {
  return (
    <span className="portal-wordmark">
      <span className="portal-mark" aria-hidden="true"><GraduationCap strokeWidth={1.75} /></span>
      {!tileOnly && <span>instiora.</span>}
    </span>
  );
}

const railQuery = "(min-width: 48rem)";
const shellDate = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

const navigationGroups: Readonly<Record<string, string>> = {
  "": "Workspace",
  classes: "Academics", attendance: "Academics", day: "Academics", timetable: "Academics", marks: "Academics",
  academics: "Administration", identity: "Administration", fees: "Administration", audit: "Administration",
  notices: "Campus life", calendar: "Campus life", leave: "Campus life",
  syllabus: "Learning", learning: "Learning",
  transport: "Campus", library: "Campus", gallery: "Campus", "qr-attendance": "Campus",
  "college-contact": "Campus", "campus-settings": "Campus",
};

export function PortalWorkspace({ portal, name, user, pages, modules, signOut, children }: {
  portal: Portal;
  name: string;
  user: AuthUser;
  pages: readonly PortalPage[];
  modules?: CampusAvailability;
  signOut: ReactNode;
  children: ReactNode;
}) {
  const { pathname, hash, key } = useLocation();
  const previousPath = useRef(pathname);
  const main = useRef<HTMLElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const [hasRail, setHasRail] = useState(() => window.matchMedia(railQuery).matches);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const visiblePages = pages.filter(({ module }) => !module || modules?.[module] === true);
  const menu = visiblePages.filter(({ Shortcut }) => !Shortcut).map((page) => ({
    ...page,
    group: portal === "student" && page.path === "fees" ? "Academics" : navigationGroups[page.path] ?? "Workspace",
  }));
  const shortcuts = visiblePages.flatMap(({ path, Shortcut }) => Shortcut ? [{ path, Shortcut }] : []);
  const hasHelpDesk = visiblePages.some(({ path }) => path === "help-desk");
  const hasCollegeContact = visiblePages.some(({ path }) => path === "college-contact");
  const current = pages.find(({ path }) => path === pathname.split("/")[1])?.label
    ?? (pathname === "/profile" ? "Profile & settings" : portalTitle(portal));
  const WorkspaceIcon = portal === "student" ? GraduationCap : BriefcaseBusiness;

  useEffect(() => {
    document.title = `${portalTitle(portal)} | ${name}`;
  }, [name, portal]);

  useEffect(() => {
    const media = window.matchMedia(railQuery);
    function resize() {
      if (media.matches && drawer.current?.open) {
        drawer.current.close();
        setDrawerOpen(false);
        main.current?.focus({ preventScroll: true });
      }
      setHasRail(media.matches);
    }
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);

  useEffect(() => {
    if (previousPath.current !== pathname) {
      previousPath.current = pathname;
      drawer.current?.close();
      window.scrollTo(0, 0);
      main.current?.focus({ preventScroll: true });
    }
    if (pathname !== "/profile" || !hash || !main.current) return;
    const focusSection = () => {
      const section = document.getElementById(hash.slice(1));
      if (!section || !main.current?.contains(section)) return false;
      section.focus({ preventScroll: true });
      section.scrollIntoView({ block: "start" });
      return true;
    };
    if (focusSection() || hash !== "#profile-password") return;
    // The password form mounts after the profile's linked sign-in methods load.
    const observer = new MutationObserver(() => { if (focusSection()) observer.disconnect(); });
    observer.observe(main.current, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [pathname, hash, key]);

  const sidebar = (
    <div className="portal-sidebar">
      <div className="portal-sidebar-brand">
        <BrandMark />
        {!hasRail && <button className="portal-icon-button" type="button" aria-label="Close navigation"
          onClick={() => drawer.current?.close()}><X aria-hidden="true" /></button>}
      </div>
      <div className="portal-identity" title={`${portalTitle(portal)} · ${name}`}>
        <span className="portal-icon-tile"><WorkspaceIcon aria-hidden="true" /></span>
        <div className="min-w-0">
          <strong>{portalTitle(portal)}</strong>
          <span>{name}</span>
        </div>
      </div>
      <nav className="portal-nav" aria-label="Portal navigation" onClick={(event) => {
        if (event.target instanceof Element && event.target.closest("a") && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
          drawer.current?.close();
        }
      }}>
        {menu.map(({ path, label, icon: Icon, group }, index) => (
          <Fragment key={path}>
            {menu[index - 1]?.group !== group && <p className="portal-eyebrow">{group}</p>}
            <NavLink className="portal-nav-link" title={label} to={path ? `/${path}` : "/"} end={!path}>
              <Icon aria-hidden="true" /><span>{label}</span>
            </NavLink>
          </Fragment>
        ))}
        <p className="portal-eyebrow">Personal</p>
        <NavLink className="portal-nav-link" to="/profile" title="Profile & settings">
          <Settings aria-hidden="true" /><span>Profile &amp; settings</span>
        </NavLink>
      </nav>
      {hasHelpDesk && (
        <Link className="portal-help" to="/help-desk" aria-label="Open the college help desk" title="Open the college help desk"
          onClick={() => drawer.current?.close()}>
          <Sparkles aria-hidden="true" />
          <strong>A little help goes a long way.</strong>
          <p>Your college team is here for you.</p>
          <ChevronRight aria-hidden="true" />
        </Link>
      )}
      <div className="portal-account-actions">
        <AccountChip user={user} />
        <div className="portal-sign-out">{signOut}</div>
      </div>
    </div>
  );

  return (
    <div className="portal-workspace" data-portal={portal}>
      <a className="portal-skip" href="#portal-content">Skip to content</a>
      {hasRail ? <aside className="portal-rail">{sidebar}</aside> : (
        <dialog className="portal-drawer" ref={drawer} id="workspace-navigation" aria-label="Workspace menu"
          onClose={() => setDrawerOpen(false)} onClick={(event) => {
            if (event.target === event.currentTarget) drawer.current?.close();
          }}>
          {sidebar}
        </dialog>
      )}
      <header className="portal-topbar">
        <div className="portal-topbar-inner">
          {!hasRail && <button type="button" className="portal-icon-button" aria-label="Open navigation" aria-haspopup="dialog"
            aria-expanded={drawerOpen} aria-controls="workspace-navigation" onClick={() => {
              drawer.current?.showModal();
              setDrawerOpen(true);
            }}><Menu aria-hidden="true" /></button>}
          <div className="portal-breadcrumb">
            <span>Workspace</span><ChevronRight aria-hidden="true" /><strong>{current}</strong>
          </div>
          <div className="portal-date"><CalendarDays aria-hidden="true" />{shellDate.format(new Date())}</div>
          {shortcuts.length > 0 && (
            <nav className="portal-shortcuts" aria-label="Portal shortcuts">
              {shortcuts.map(({ path, Shortcut }) => <Shortcut key={path} user={user} instituteName={name} />)}
            </nav>
          )}
          <AccountMenu user={user} hasCollegeContact={hasCollegeContact} hasHelpDesk={hasHelpDesk} signOut={signOut} />
        </div>
      </header>
      <main ref={main} className="portal-main" id="portal-content" tabIndex={-1}>{children}</main>
    </div>
  );
}
