import type { AuthUser, CampusModule, Role } from "@instiora/shared";
import { BookOpen, Calculator, CircleCheck, Code2, FlaskConical, Landmark, Settings } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useEffect, useRef, type ComponentType, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import type { Portal } from "./auth-api";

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

export function BrandMark() {
  return (
    <span className="portal-mark" aria-hidden="true">
      <Landmark size={22} strokeWidth={1.7} />
    </span>
  );
}

export function PortalSplash({ name, sessionReady, methodsReady }: {
  name: string;
  sessionReady: boolean;
  methodsReady: boolean;
}) {
  const completed = Number(sessionReady) + Number(methodsReady);
  return (
    <main className="portal-splash">
      <div className="portal-splash-inner">
        <div className="portal-splash-art" aria-hidden="true">
          <BrandMark />
          <div className="portal-splash-orbit">
            <span><BookOpen size={16} /></span>
            <span><FlaskConical size={16} /></span>
            <span><Calculator size={16} /></span>
            <span><Code2 size={16} /></span>
          </div>
        </div>
        <div className="text-center">
          <p className="break-words text-lg font-medium text-white/85">{name}</p>
          <h1 className="mt-1 text-4xl font-semibold tracking-tight">Student Portal</h1>
        </div>
        <ul className="portal-splash-features" aria-label="Portal features">
          <li>Attendance</li><li>Timetable</li><li>Marks</li>
        </ul>
        <div className="portal-progress-line">
          <progress className="portal-progress" value={completed} max={2} aria-label="Portal startup checks" />
          <span aria-hidden="true">{completed * 50}%</span>
        </div>
        <ul className="grid gap-2 text-sm text-white/80" aria-live="polite">
          <li className="flex items-center gap-2.5">
            {sessionReady ? <CircleCheck size={16} aria-hidden="true" /> : <span className="portal-pending-dot" />}
            {sessionReady ? "Session check complete" : "Checking your session"}
          </li>
          <li className="flex items-center gap-2.5">
            {methodsReady ? <CircleCheck size={16} aria-hidden="true" /> : <span className="portal-pending-dot" />}
            {methodsReady ? "Institute check complete" : "Looking up your institute"}
          </li>
        </ul>
      </div>
    </main>
  );
}

export function PortalWorkspace({ portal, name, user, pages, signOut, children }: {
  portal: Portal;
  name: string;
  user: AuthUser;
  pages: readonly PortalPage[];
  signOut: ReactNode;
  children: ReactNode;
}) {
  const { pathname } = useLocation();
  const previousPath = useRef(pathname);
  const main = useRef<HTMLElement>(null);
  const shortcuts = pages.flatMap(({ path, Shortcut }) => Shortcut ? [{ path, Shortcut }] : []);

  useEffect(() => {
    document.title = `${portalTitle(portal)} | ${name}`;
  }, [name, portal]);

  useEffect(() => {
    window.scrollTo(0, 0);
    if (previousPath.current !== pathname) {
      previousPath.current = pathname;
      main.current?.focus({ preventScroll: true });
    }
  }, [pathname]);

  return (
    <div className="portal-workspace" data-portal={portal}>
      <a className="portal-skip" href="#portal-content">Skip to content</a>
      <aside className="portal-sidebar">
        <div className="portal-identity">
          <BrandMark />
          <div className="min-w-0">
            <p className="break-words font-semibold tracking-tight">{name}</p>
            <p className="text-xs text-muted-foreground">{portalTitle(portal)}</p>
          </div>
        </div>
        <nav className="portal-nav" aria-label="Portal navigation">
          {pages.filter(({ Shortcut }) => !Shortcut).map(({ path, label, icon: Icon }) => (
            <NavLink key={path} className="portal-nav-link" to={path ? `/${path}` : "/"} end={!path}>
              <Icon size={18} aria-hidden="true" strokeWidth={1.8} />
              {label}
            </NavLink>
          ))}
          <NavLink className="portal-nav-link" to="/profile">
            <Settings size={18} aria-hidden="true" strokeWidth={1.8} />
            Profile &amp; settings
          </NavLink>
        </nav>
        <div className="portal-account-actions">
          <div className="portal-account">
            <span className="portal-avatar" aria-hidden="true">{user.displayName.trim().slice(0, 1).toUpperCase()}</span>
            <div className="min-w-0">
              <p className="break-words text-sm font-semibold">{user.displayName}</p>
              <p className="text-xs capitalize text-muted-foreground">{user.role}</p>
            </div>
          </div>
          <div className="portal-sign-out">{signOut}</div>
        </div>
      </aside>
      <main ref={main} className="portal-main" id="portal-content" tabIndex={-1}>
        {shortcuts.length > 0 && (
          <nav className="mb-3 flex justify-end gap-2" aria-label="Portal shortcuts">
            {shortcuts.map(({ path, Shortcut }) => <Shortcut key={path} user={user} instituteName={name} />)}
          </nav>
        )}
        {children}
      </main>
    </div>
  );
}
