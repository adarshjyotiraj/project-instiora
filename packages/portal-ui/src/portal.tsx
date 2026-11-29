import type { AuthUser } from "@instiora/shared";
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { StrictMode, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { academicSessionChangeEvent, authApi, errorMessage, restoreSession, type Portal } from "./auth-api";
import { ChangePassword, ForgotPassword, portalAllowsUser, ResetPassword, SignIn } from "./auth-forms";
import { LoadState, PageHeading } from "./academic-ui";
import { useCampusModules } from "./campus-api";
import { campusAdminPage, collegeContactPage } from "./campus-settings";
import { Button, EmptyState, ErrorNotice } from "./controls";
import { PortalFrame, PortalSplash } from "./entry";
import { galleryPage } from "./gallery";
import { getIdentityOptions, identityOptionsKey } from "./identity-api";
import { learningPage } from "./learning-pages";
import { libraryPage } from "./library";
import { notificationsPage } from "./notification-pages";
import { ToastProvider, TooltipProvider } from "./primitives";
import { ProfilePage } from "./profile";
import { qrAttendancePage } from "./qr-attendance";
import { studentPages } from "./student";
import { helpDeskPage, inboxPage } from "./support-pages";
import { transportPage } from "./transport-pages";
import { PortalWorkspace, type PortalPage, type PortalPageProps } from "./workspace";

export { academicDownload, academicRequest, apiRequest, ApiError, errorMessage } from "./auth-api";
export type { ApiRequestOptions } from "./auth-api";
export { Button, Card, EmptyState, ErrorNotice, InputField, Metric, SelectField, StatusChip, StatusNotice, TextAreaField } from "./controls";
export type { SelectOption } from "./controls";
export { Avatar, PillTabs, PortalDialog, PortalToast, PortalTooltip, ProgressBar, ToastProvider, TooltipProvider } from "./primitives";
export { TablePage } from "./table";
export { FeeDownload, FeeInstallments, FeePayments, FeeTotalsView, feeKey, feeMethodLabels, feeMoney, feeRequest } from "./fee-ui";
export { getIdentityOptions, identityOptionsKey, identityRequest, methodLabels } from "./identity-api";
export type { IdentityOptions, LinkedMethod, LinkedMethods } from "./identity-api";
export { usePendingLearning } from "./learning-api";
export type { PortalPage, PortalPageProps } from "./workspace";

const sessionKey = ["auth", "session"] as const;

function useInviteCode() {
  const location = useLocation();
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const [fromLink, setFromLink] = useState(false);

  useEffect(() => {
    const { pathname, search, hash } = location;
    if (pathname !== "/" && pathname !== "/login") return;

    const query = new URLSearchParams(search);
    const fragment = new URLSearchParams(hash.slice(1));
    const invite = fragment.get("invite") ?? query.get("invite");
    if (invite === null) return;

    setCode(invite);
    setFromLink(Boolean(invite));
    const hasHashInvite = fragment.has("invite");
    query.delete("invite");
    fragment.delete("invite");
    void navigate({
      pathname,
      search: query.size ? `?${query}` : "",
      hash: hasHashInvite ? (fragment.size ? `#${fragment}` : "") : hash,
    }, { replace: true });
  }, [location, navigate]);

  function clear() {
    setCode("");
    setFromLink(false);
  }
  return { code, setCode, fromLink, clear };
}

type AuthenticatedPortalProps = PortalPageProps & {
  portal: Portal;
  pages: readonly PortalPage[];
  signOut: ReactNode;
  onSession: (user: AuthUser) => void;
};

function AuthenticatedPortal(props: AuthenticatedPortalProps) {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false, gcTime: 0 },
      mutations: { gcTime: 0 },
    },
  }));
  return (
    <QueryClientProvider client={queryClient}>
      <AuthenticatedWorkspace {...props} />
    </QueryClientProvider>
  );
}

function AuthenticatedWorkspace({ portal, pages, user, instituteName, signOut, onSession }: AuthenticatedPortalProps) {
  const modules = useCampusModules(user);
  const availablePages: readonly PortalPage[] = [
    ...pages, learningPage, transportPage, libraryPage, galleryPage, qrAttendancePage, collegeContactPage, campusAdminPage,
    inboxPage, notificationsPage, helpDeskPage,
  ];
  const allowedPages = availablePages.filter(({ roles }) => !roles || roles.includes(user.role));

  return (
    <PortalWorkspace portal={portal} name={instituteName} user={user} pages={allowedPages} modules={modules.data} signOut={signOut}>
        <Routes>
          {allowedPages.map(({ path, Component, label, module }) => path ? (
            <Route key={path} path={path} element={module && (
              modules.isPending || modules.isError || modules.data?.[module] === false
            ) ? (
              <div className="grid gap-4">
                <PageHeading title={label} />
                <LoadState busy={modules.isPending} error={modules.error}
                  onRetry={() => void modules.refetch()} label="campus availability" />
                {modules.data?.[module] === false && <EmptyState>This module is unavailable.</EmptyState>}
              </div>
            ) : <Component user={user} instituteName={instituteName} />} />
          ) : (
            <Route key={path} index element={<Component user={user} instituteName={instituteName} />} />
          ))}
          {!allowedPages.some(({ path }) => path === "") && (
            <Route index element={(
              <header className="academic-page-heading">
                <h1>{portal === "student" ? "Student Portal" : "Staff Portal"}</h1>
                <p>Welcome, {user.displayName}.</p>
              </header>
            )} />
          )}
          <Route path="profile" element={<ProfilePage portal={portal} user={user} onSession={onSession} />} />
          <Route path="change-password" element={<Navigate to="/profile" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
    </PortalWorkspace>
  );
}

function PortalRoutes({ portal, pages }: { portal: Portal; pages: readonly PortalPage[] }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const session = useQuery({ queryKey: sessionKey, queryFn: restoreSession, staleTime: Infinity });
  const options = useQuery({ queryKey: identityOptionsKey, queryFn: getIdentityOptions });
  const invite = useInviteCode();
  const name = options.data?.instituteName || "Instiora";
  const user = session.data;
  const allowedUser = user && portalAllowsUser(portal, user) ? user : null;
  const providerSignInFailed = pathname === "/login" && new URLSearchParams(search).get("oidc") === "failed";

  useEffect(() => {
    const reconcileSession = () => { void queryClient.invalidateQueries({ queryKey: sessionKey }); };
    window.addEventListener(academicSessionChangeEvent, reconcileSession);
    return () => window.removeEventListener(academicSessionChangeEvent, reconcileSession);
  }, [queryClient]);

  async function clearSession() {
    await queryClient.cancelQueries({ queryKey: sessionKey });
    queryClient.setQueryData(sessionKey, null);
  }

  const logout = useMutation({
    mutationFn: authApi.logout,
    onSuccess: async () => {
      await clearSession();
      invite.clear();
      navigate("/", { replace: true });
      void options.refetch();
    },
  });

  function updateSession(nextUser: AuthUser) {
    queryClient.setQueryData(sessionKey, nextUser);
  }

  function saveSession(nextUser: AuthUser) {
    updateSession(nextUser);
    invite.clear();
    navigate(nextUser.mustChangePassword ? "/change-password" : "/", { replace: true });
  }

  const signOut = (
    <>
      {logout.isError && (
        <ErrorNotice>{errorMessage(logout.error, "Sign-out failed. Try again.")}</ErrorNotice>
      )}
      <Button variant="outline" title="Sign out" disabled={logout.isPending} onClick={() => logout.mutate()}>
        <LogOut className="size-5" aria-hidden="true" />
        <span>{logout.isPending ? "Signing out…" : "Sign out"}</span>
      </Button>
    </>
  );

  let home: ReactNode;
  let workspace: ReactNode;
  if (session.isPending || (allowedUser && !allowedUser.mustChangePassword && options.isPending)) {
    workspace = <PortalSplash name={name} portal={portal} sessionReady={!session.isPending} methodsReady={!options.isPending} />;
  } else if (session.isError) {
    home = (
      <>
        <ErrorNotice>{errorMessage(session.error, "Your session could not be checked.")}</ErrorNotice>
        <Button variant="outline" onClick={() => void session.refetch()}>Try again</Button>
      </>
    );
  } else if (!allowedUser || ((invite.fromLink || providerSignInFailed) && !allowedUser.mustChangePassword)) {
    home = <SignIn portal={portal} options={options} invite={invite} otherPortalSession={Boolean(user && !allowedUser)}
      onSession={saveSession} onReturnToPortal={allowedUser ? () => {
        invite.clear();
        void navigate("/", { replace: true });
      } : undefined} />;
  } else if (allowedUser.mustChangePassword) {
    home = <Navigate to="/change-password" replace />;
  } else {
    workspace = <AuthenticatedPortal
      key={`${allowedUser.id}:${allowedUser.role}`}
      user={allowedUser}
      instituteName={name}
      portal={portal}
      pages={pages}
      signOut={signOut}
      onSession={updateSession}
    />;
  }

  const publicFrame = (children: ReactNode) => <PortalFrame name={name} portal={portal}>{children}</PortalFrame>;

  return (
    <Routes>
      <Route path="forgot-password" element={publicFrame(<ForgotPassword />)} />
      <Route path="reset-password" element={publicFrame(<ResetPassword onReset={clearSession} />)} />
      {workspace ? <Route path="*" element={workspace} /> : (
        <>
          <Route index element={publicFrame(home)} />
          <Route path="login" element={publicFrame(home)} />
          <Route path="change-password" element={allowedUser ? publicFrame(
            <>
              <ChangePassword user={allowedUser} onSession={saveSession} />
              {signOut}
            </>,
          ) : <Navigate to="/" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </>
      )}
    </Routes>
  );
}

interface PortalAppOptions {
  portal: Portal;
  basename: string;
  pages?: readonly PortalPage[];
}

export function PortalApp({ portal, basename, pages = portal === "student" ? studentPages : [] }: PortalAppOptions) {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  }));

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter basename={basename}>
        <TooltipProvider>
          <ToastProvider>
            <PortalRoutes portal={portal} pages={pages} />
          </ToastProvider>
        </TooltipProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );
}

export function mountPortal(
  container: HTMLElement,
  { portal, basename, enableServiceWorker, pages }: PortalAppOptions & {
    enableServiceWorker: boolean;
  },
) {
  createRoot(container).render(
    <StrictMode>
      <PortalApp portal={portal} basename={basename} pages={pages} />
    </StrictMode>,
  );

  if (enableServiceWorker && "serviceWorker" in navigator) {
    void navigator.serviceWorker.register(`${basename}sw.js`, { scope: basename }).catch((error: unknown) => {
      console.error("The portal service worker could not be registered.", error);
    });
  }
}
