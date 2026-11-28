import type { AuthUser } from "@instiora/shared";
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { StrictMode, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { academicSessionChangeEvent, authApi, errorMessage, restoreSession, type Portal } from "./auth-api";
import { ChangePassword, ForgotPassword, portalAllowsUser, ResetPassword, SignIn } from "./auth-forms";
import { Button, ErrorNotice, StatusNotice } from "./controls";
import { ProfilePage } from "./profile";
import { studentPages } from "./student";
import { BrandMark, PortalSplash, PortalWorkspace, type PortalPage, type PortalPageProps } from "./workspace";

export { academicRequest, apiRequest, ApiError, errorMessage } from "./auth-api";
export { Button, ErrorNotice, InputField, StatusNotice } from "./controls";
export type { PortalPage, PortalPageProps } from "./workspace";

const sessionKey = ["auth", "session"] as const;
const methodsKey = ["auth", "methods"] as const;

function PortalFrame({
  name,
  portal,
  children,
}: {
  name: string;
  portal: Portal;
  children: ReactNode;
}) {
  const heading = portal === "student" ? "Student portal" : "Staff portal";

  useEffect(() => {
    document.title = `${heading} | ${name}`;
  }, [name, heading]);

  return (
    <main className="portal-frame" data-portal={portal}>
      <header className="portal-brand">
        <div className="portal-brand-inner">
          <div className="flex items-center gap-3 text-lg font-semibold tracking-tight">
            <BrandMark />
            <span>{name}</span>
          </div>
          <h1 className="max-w-[12ch] text-balance text-4xl font-semibold tracking-[-0.055em] sm:text-5xl lg:text-7xl">
            {heading}
          </h1>
        </div>
      </header>
      <section aria-label="Account access" className="portal-content">
        <div className="grid w-full max-w-[26rem] gap-6">{children}</div>
      </section>
    </main>
  );
}

function AuthenticatedPortal({ portal, pages, user, instituteName, signOut, onSession }: PortalPageProps & {
  portal: Portal;
  pages: readonly PortalPage[];
  signOut: ReactNode;
  onSession: (user: AuthUser) => void;
}) {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false, gcTime: 0 },
      mutations: { gcTime: 0 },
    },
  }));
  const allowedPages = pages.filter(({ roles }) => !roles || roles.includes(user.role));

  return (
    <QueryClientProvider client={queryClient}>
      <PortalWorkspace portal={portal} name={instituteName} user={user} pages={allowedPages} signOut={signOut}>
        <Routes>
          {allowedPages.map(({ path, Component }) => path ? (
            <Route key={path} path={path} element={<Component user={user} instituteName={instituteName} />} />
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
          <Route path="profile" element={<ProfilePage user={user} onSession={onSession} />} />
          <Route path="change-password" element={<Navigate to="/profile" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </PortalWorkspace>
    </QueryClientProvider>
  );
}

function PortalRoutes({ portal, pages }: { portal: Portal; pages: readonly PortalPage[] }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const session = useQuery({ queryKey: sessionKey, queryFn: restoreSession, staleTime: Infinity });
  const methods = useQuery({ queryKey: methodsKey, queryFn: authApi.methods, staleTime: 60_000 });
  const name = methods.data?.instituteName || "Instiora";
  const user = session.data;
  const allowedUser = user && portalAllowsUser(portal, user) ? user : null;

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
      navigate("/", { replace: true });
    },
  });

  function updateSession(nextUser: AuthUser) {
    queryClient.setQueryData(sessionKey, nextUser);
  }

  function saveSession(nextUser: AuthUser) {
    updateSession(nextUser);
    navigate(nextUser.mustChangePassword ? "/change-password" : "/", { replace: true });
  }

  const signOut = (
    <>
      {logout.isError && (
        <ErrorNotice>{errorMessage(logout.error, "Sign-out failed. Try again.")}</ErrorNotice>
      )}
      <Button variant="outline" disabled={logout.isPending} onClick={() => logout.mutate()}>
        {logout.isPending ? "Signing out…" : "Sign out"}
      </Button>
    </>
  );

  let home: ReactNode;
  let workspace: ReactNode;
  if (session.isPending || (allowedUser && !allowedUser.mustChangePassword && methods.isPending)) {
    workspace = portal === "student" ? (
      <PortalSplash name={name} sessionReady={!session.isPending} methodsReady={!methods.isPending} />
    ) : <PortalFrame name={name} portal={portal}><StatusNotice>Checking your session…</StatusNotice></PortalFrame>;
  } else if (session.isError) {
    home = (
      <>
        <ErrorNotice>{errorMessage(session.error, "Your session could not be checked.")}</ErrorNotice>
        <Button variant="outline" onClick={() => void session.refetch()}>Try again</Button>
      </>
    );
  } else if (!allowedUser) {
    home = <SignIn portal={portal} methods={methods} otherPortalSession={Boolean(user)} onSession={saveSession} />;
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
        <PortalRoutes portal={portal} pages={pages} />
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
