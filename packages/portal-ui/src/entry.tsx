import { BookOpen, BriefcaseBusiness, Calculator, CalendarDays, CheckCheck, CircleCheck, Code2, FlaskConical, GraduationCap, Landmark } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import type { Portal } from "./auth-api";
import { ProgressBar } from "./primitives";
import { BrandMark, portalTitle } from "./workspace";

export function PortalFrame({ name, portal, children }: { name: string; portal: Portal; children: ReactNode }) {
  const heading = portal === "student" ? "Student portal" : "Staff portal";
  const WorkspaceIcon = portal === "student" ? GraduationCap : BriefcaseBusiness;
  useEffect(() => {
    document.title = `${heading} | ${name}`;
  }, [name, heading]);

  return (
    <main className="portal-frame" data-portal={portal}>
      <header className="portal-brand">
        <BrandMark />
        <div className="portal-brand-inner">
          <span className="portal-institute"><Landmark aria-hidden="true" />{name}</span>
          <h1>{heading}</h1>
          <p>Small steps. Bright possibilities.</p>
          <div className="portal-book" aria-hidden="true">
            <span className="portal-book-chip"><CheckCheck />Stay on track</span>
            <span className="portal-book-chip"><CalendarDays />Find your rhythm</span>
          </div>
        </div>
      </header>
      <section aria-label="Account access" className="portal-content">
        <div className="portal-entry-form">
          <div className="portal-entry-label">
            <span className="portal-icon-tile"><WorkspaceIcon aria-hidden="true" /></span>
            <p className="portal-eyebrow">{portal === "student" ? "Student portal" : "Staff workspace"}</p>
          </div>
          {children}
        </div>
      </section>
    </main>
  );
}

export function PortalSplash({ name, portal, sessionReady, methodsReady }: {
  name: string;
  portal: Portal;
  sessionReady: boolean;
  methodsReady: boolean;
}) {
  const completed = Number(sessionReady) + Number(methodsReady);
  const features = portal === "student" ? ["Attendance", "Timetable", "Marks"] : ["Inbox", "Notifications"];
  return (
    <main className="portal-splash">
      <div className="portal-splash-inner">
        <BrandMark />
        <div className="portal-splash-art" aria-hidden="true">
          <BrandMark tileOnly />
          <div className="portal-splash-orbit">
            <span><BookOpen /></span><span><FlaskConical /></span><span><Calculator /></span><span><Code2 /></span>
          </div>
        </div>
        <div className="portal-splash-heading">
          <p>{name}</p>
          <h1>{portalTitle(portal)}</h1>
        </div>
        <ul className="portal-splash-features" aria-label="Portal features">
          {features.map((feature) => <li key={feature}>{feature}</li>)}
        </ul>
        <div className="portal-progress-line">
          <ProgressBar value={completed} max={2} tone="inverse" label="Portal startup checks" />
          <span aria-hidden="true">{completed * 50}%</span>
        </div>
        <ul className="portal-startup-checks" aria-live="polite">
          <li>
            {sessionReady ? <CircleCheck aria-hidden="true" /> : <span className="portal-pending-dot" />}
            {sessionReady ? "Session check complete" : portal === "staff" ? "Checking your session…" : "Checking your session"}
          </li>
          <li>
            {methodsReady ? <CircleCheck aria-hidden="true" /> : <span className="portal-pending-dot" />}
            {methodsReady ? "Institute check complete" : "Looking up your institute"}
          </li>
        </ul>
      </div>
    </main>
  );
}
