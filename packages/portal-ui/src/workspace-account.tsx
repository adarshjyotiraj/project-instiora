import type { AuthUser } from "@instiora/shared";
import { useQuery } from "@tanstack/react-query";
import { Bell, ChevronDown, ExternalLink, KeyRound, LifeBuoy, Link2, UserRound } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useDirectory } from "./campus-settings";
import { Avatar } from "./primitives";
import { linkedMethodsOptions } from "./profile-methods";

export function AccountChip({ user }: { user: AuthUser }) {
  return (
    <span className="portal-account">
      <Avatar name={user.displayName} />
      <span className="portal-account-name">
        <strong>{user.displayName}</strong>
        <span>{user.role}</span>
      </span>
    </span>
  );
}

function AccountLinks({ user, hasCollegeContact, hasHelpDesk }: {
  user: AuthUser;
  hasCollegeContact: boolean;
  hasHelpDesk: boolean;
}) {
  const methods = useQuery(linkedMethodsOptions(user));
  const directory = useDirectory(user).data?.directory;
  const hasPassword = methods.data?.methods.some(({ provider, enabled }) => provider === "password" && enabled);
  return (
    <>
      <Link to="/profile"><UserRound />Profile &amp; settings</Link>
      {hasPassword && <Link to="/profile#profile-password"><KeyRound />Change password</Link>}
      <Link to="/profile#sign-in-methods-heading"><Link2 />Linked sign-in methods</Link>
      <Link to="/profile#notification-preferences"><Bell />Notification settings</Link>
      {(hasCollegeContact || hasHelpDesk) && <Link to={hasCollegeContact ? "/profile#profile-college-support" : "/help-desk"}>
        <LifeBuoy />Help and support
      </Link>}
      {!hasCollegeContact && !hasHelpDesk && directory?.helpAndSupport && <details className="portal-account-support">
        <summary><LifeBuoy />Help and support</summary>
        <p>{directory.helpAndSupport}</p>
      </details>}
      {directory && directory.socialLinks.length > 0 && <div className="portal-account-socials">
        <p className="portal-eyebrow">Social links</p>
        {directory.socialLinks.map(({ label, url }, index) => (
          <a key={`${url}-${index}`} href={url} rel="noreferrer"><ExternalLink />{label}</a>
        ))}
      </div>}
    </>
  );
}

export function AccountMenu({ user, hasCollegeContact, hasHelpDesk, signOut }: {
  user: AuthUser;
  hasCollegeContact: boolean;
  hasHelpDesk: boolean;
  signOut: ReactNode;
}) {
  const panelId = useId();
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  return (
    <div className="portal-account-menu" ref={container} onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }} onKeyDown={(event) => {
      if (event.key === "Escape" && open) {
        event.preventDefault();
        setOpen(false);
        trigger.current?.focus();
      }
    }}>
      <button ref={trigger} type="button" className="portal-account-trigger" aria-controls={panelId}
        aria-label={`Account menu for ${user.displayName}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <AccountChip user={user} /><ChevronDown className="portal-account-chevron" aria-hidden="true" />
      </button>
      <div id={panelId} hidden={!open} className="portal-account-panel">
        {open && <>
          <AccountChip user={user} />
          <nav aria-label="Account shortcuts" onClick={(event) => {
            if (event.target instanceof Element && event.target.closest("a")) {
              setOpen(false);
              trigger.current?.focus({ preventScroll: true });
            }
          }}>
            <AccountLinks user={user} hasCollegeContact={hasCollegeContact} hasHelpDesk={hasHelpDesk} />
          </nav>
          <div className="portal-menu-logout">{signOut}</div>
        </>}
      </div>
    </div>
  );
}
