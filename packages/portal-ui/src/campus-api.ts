import type { AuthUser, CampusAvailability } from "@instiora/shared";
import { useQuery } from "@tanstack/react-query";
import { academicRequest } from "./auth-api";

export function campusRequest<T>(user: AuthUser, path: string, options?: Parameters<typeof academicRequest>[2]) {
  return academicRequest<T>(user, `/api/v1/campus/${path}`, options);
}

export function campusModuleKey(user: AuthUser) {
  return ["campus", user.id, "modules"] as const;
}

export function useCampusModules(user: AuthUser) {
  return useQuery({
    queryKey: campusModuleKey(user),
    queryFn: ({ signal }) => campusRequest<CampusAvailability>(user, "modules", { signal }),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    refetchInterval: 30_000,
  });
}
