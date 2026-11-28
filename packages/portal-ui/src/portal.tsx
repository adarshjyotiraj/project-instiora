import type { AuthUser } from "@instiora/shared";
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Landmark } from "lucide-react";
import { StrictMode, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { authApi, errorMessage, restoreSession, type Portal } from "./auth-api";
import { ChangePassword, ForgotPassword, PanelTitle, portalAllowsUser, ResetPassword, SignIn } from "./auth-forms";
import { Button, ErrorNotice, StatusNotice } from "./controls";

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
            <span className="grid size-10 shrink-0 place-items-center rounded-md border border-white/25 bg-white/10">
              <Landmark aria-hidden="true" size={21} strokeWidth={1.7} />
            </span>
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

function PortalRoutes({ portal }: { portal: Portal }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const session = useQuery({ queryKey: sessionKey, queryFn: restoreSession, staleTime: Infinity });
  const methods = useQuery({ queryKey: methodsKey, queryFn: authApi.methods, staleTime: 60_000 });
  const name = methods.data?.instituteName || "Instiora";
  const user = session.data;
  const allowedUser = user && portalAllowsUser(portal, user) ? user : null;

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

  function saveSession(nextUser: AuthUser) {
    queryClient.setQueryData(sessionKey, nextUser);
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
  if (session.isPending) {
    home = <StatusNotice>Checking your session…</StatusNotice>;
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
    home = (
      <>
        <PanelTitle>You’re signed in</PanelTitle>
        <p className="break-words text-muted-foreground">Signed in as {allowedUser.displayName}.</p>
        {signOut}
      </>
    );
  }

  return (
    <PortalFrame name={name} portal={portal}>
      <Routes>
        <Route index element={home} />
        <Route
          path="change-password"
          element={allowedUser ? (
            <>
              <ChangePassword user={allowedUser} onSession={saveSession} />
              {signOut}
            </>
          ) : session.isPending || session.isError ? home : <Navigate to="/" replace />}
        />
        <Route path="forgot-password" element={<ForgotPassword />} />
        <Route path="reset-password" element={<ResetPassword onReset={clearSession} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </PortalFrame>
  );
}

export function PortalApp({ portal, basename }: { portal: Portal; basename: string }) {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  }));

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter basename={basename}>
        <PortalRoutes portal={portal} />
      </BrowserRouter>
    </QueryClientProvider>
  );
}

export function mountPortal(
  container: HTMLElement,
  { portal, basename, enableServiceWorker }: {
    portal: Portal;
    basename: string;
    enableServiceWorker: boolean;
  },
) {
  createRoot(container).render(
    <StrictMode>
      <PortalApp portal={portal} basename={basename} />
    </StrictMode>,
  );

  if (enableServiceWorker && "serviceWorker" in navigator) {
    void navigator.serviceWorker.register(`${basename}sw.js`, { scope: basename }).catch((error: unknown) => {
      console.error("The portal service worker could not be registered.", error);
    });
  }
}
