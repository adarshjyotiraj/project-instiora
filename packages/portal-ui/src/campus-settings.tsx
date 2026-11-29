import { zodResolver } from "@hookform/resolvers/zod";
import {
  campusModules, campusModuleUpdateSchema, campusServices, campusServiceUpdateSchema, instituteDirectorySchema,
  type AcademicPage, type AuthUser, type CampusAvailability, type CampusModule, type CampusService, type InstituteDirectory,
  type StudentServiceRow,
} from "@instiora/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Building2, ContactRound, Globe, LifeBuoy, Mail, MapPin, PanelsTopLeft, Phone } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { useFieldArray, useForm } from "react-hook-form";
import { Link } from "react-router-dom";
import { LoadState, PageHeading, Pagination } from "./academic-ui";
import { errorMessage } from "./auth-api";
import { campusModuleKey, campusRequest, useCampusModules } from "./campus-api";
import { CampusTextArea } from "./communication-pages";
import { Button, EmptyState, ErrorNotice, InputField, linkClass, StatusNotice } from "./controls";
import type { PortalPage, PortalPageProps } from "./workspace";

const moduleLabels = { transport: "Transport", library: "Library", gallery: "Gallery", qr: "QR attendance" } satisfies Record<CampusModule, string>;
const serviceKey = (user: AuthUser) => ["campus", user.id, "services"] as const;
const directoryKey = (user: AuthUser) => ["campus", user.id, "directory"] as const;
type DirectoryResponse = { name: string; directory: InstituteDirectory };

export function useDirectory(user: AuthUser) {
  return useQuery({
    queryKey: directoryKey(user),
    queryFn: ({ signal }) => campusRequest<DirectoryResponse>(user, "directory", { signal }),
  });
}

function CampusModuleSettings({ user }: { user: AuthUser }) {
  const query = useCampusModules(user);
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: ({ module, enabled }: { module: CampusModule; enabled: boolean }) => campusRequest<CampusAvailability>(user,
      `modules/${module}`, { method: "PUT", body: campusModuleUpdateSchema.parse({ enabled }) }),
    onSuccess: async (updated) => {
      await client.cancelQueries({ queryKey: campusModuleKey(user) });
      client.setQueryData(campusModuleKey(user), updated);
    },
  });

  return (
    <section className="academic-card" aria-labelledby="campus-modules-heading">
      <h2 id="campus-modules-heading">Campus modules</h2>
      <LoadState busy={query.isPending} error={query.error} onRetry={() => void query.refetch()} label="campus modules" />
      {query.data && <ul className="grid gap-2 sm:grid-cols-2">{campusModules.map((module) => {
        const enabled = query.data[module];
        const label = moduleLabels[module];
        const pending = mutation.isPending && mutation.variables.module === module;
        return (
          <li key={module} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3">
            <div><h3 className="font-semibold">{label}</h3><p className="text-sm text-muted-foreground">{enabled ? "Enabled" : "Disabled"}</p></div>
            <Button variant="outline" aria-label={`${enabled ? "Disable" : "Enable"} ${label}`} disabled={mutation.isPending}
              onClick={() => mutation.mutate({ module, enabled: !enabled })}>{pending ? "Saving…" : enabled ? "Disable" : "Enable"}</Button>
          </li>
        );
      })}</ul>}
      {mutation.isError && <ErrorNotice>{errorMessage(mutation.error, "Could not update the campus module.")}</ErrorNotice>}
      {mutation.isSuccess && <StatusNotice>{moduleLabels[mutation.variables.module]} availability updated.</StatusNotice>}
    </section>
  );
}

type ServiceChange = { studentId: string; service: CampusService; active: boolean };

function StudentServiceSettings({ user }: { user: AuthUser }) {
  const [search, setSearch] = useState("");
  const [q, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const client = useQueryClient();
  const params = new URLSearchParams({ page: String(page) });
  if (q) params.set("q", q);
  const query = useQuery({
    queryKey: [...serviceKey(user), page, q],
    queryFn: ({ signal }) => campusRequest<AcademicPage<StudentServiceRow>>(user, `services?${params}`, { signal }),
  });
  const mutation = useMutation({
    mutationFn: ({ studentId, service, active }: ServiceChange) => campusRequest<{ active: boolean }>(user,
      `services/${studentId}/${service}`, { method: "PUT", body: campusServiceUpdateSchema.parse({ active }) }),
    onSuccess: () => client.invalidateQueries({ queryKey: serviceKey(user) }),
  });

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setQuery(search.trim());
  }

  return (
    <section className="academic-card" aria-labelledby="student-services-heading">
      <h2 id="student-services-heading">Student services</h2>
      <form onSubmit={submitSearch} className="flex flex-wrap items-end gap-3">
        <InputField label="Search students by name or username" type="search" maxLength={80} value={search}
          onChange={(event) => setSearch(event.currentTarget.value)} />
        <Button type="submit" variant="outline">Search</Button>
      </form>
      <LoadState busy={query.isPending} error={query.error} onRetry={() => void query.refetch()} label="student services" />
      {query.data?.items.length === 0 && <StatusNotice>No matching students.</StatusNotice>}
      {query.data && <>
        {query.data.items.length > 0 && <ul className="grid gap-3">{query.data.items.map((student) => (
          <li className="grid gap-3 rounded-md border border-border p-3 lg:grid-cols-[minmax(0,1fr)_auto]" key={student.id}>
            <div className="min-w-0 break-words">
              <h3 className="font-semibold">{student.displayName}</h3>
              <p className="text-sm text-muted-foreground">{student.username}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {campusServices.map((service) => {
                const active = student.services[service];
                const label = moduleLabels[service];
                const action = active ? "Deactivate" : "Activate";
                const pending = mutation.isPending && mutation.variables.studentId === student.id && mutation.variables.service === service;
                return <Button key={service} variant="outline" aria-label={`${action} ${label} for ${student.displayName}`}
                  disabled={mutation.isPending} onClick={() => mutation.mutate({ studentId: student.id, service, active: !active })}>
                  {pending ? "Saving…" : `${action} ${label}`}
                </Button>;
              })}
            </div>
          </li>
        ))}</ul>}
        <Pagination result={query.data} onPage={setPage} label="student services" />
      </>}
      {mutation.isError && <ErrorNotice>{errorMessage(mutation.error, "Could not update the student's service.")}</ErrorNotice>}
      {mutation.isSuccess && <StatusNotice>{moduleLabels[mutation.variables.service]} service updated.</StatusNotice>}
    </section>
  );
}

function DirectoryForm({ user, initial }: { user: AuthUser; initial: InstituteDirectory }) {
  const client = useQueryClient();
  const addressId = useId();
  const helpId = useId();
  const { control, register, handleSubmit, reset, formState: { errors, isDirty } } = useForm<InstituteDirectory>({
    resolver: zodResolver(instituteDirectorySchema), defaultValues: initial,
  });
  const socials = useFieldArray({ control, name: "socialLinks" });
  const mutation = useMutation({
    mutationFn: (body: InstituteDirectory) => campusRequest<DirectoryResponse>(user, "directory", { method: "PUT", body }),
    onSuccess: async (result) => {
      await client.cancelQueries({ queryKey: directoryKey(user) });
      client.setQueryData(directoryKey(user), result);
      reset(result.directory);
    },
  });

  return (
    <form noValidate className="grid gap-4" onSubmit={handleSubmit((value) => mutation.mutate(value))}>
      <fieldset className="grid min-w-0 gap-4" disabled={mutation.isPending}>
        <div className="grid gap-4 sm:grid-cols-2">
          <InputField label="Email" type="email" autoComplete="email" maxLength={254} {...register("email")} error={errors.email?.message} />
          <InputField label="Phone" type="tel" autoComplete="tel" maxLength={30} {...register("phone")} error={errors.phone?.message} />
          <InputField label="Website" type="url" maxLength={500} {...register("website")} error={errors.website?.message} />
          <InputField label="Logo URL" type="url" maxLength={500} {...register("logo")} error={errors.logo?.message} />
        </div>
        <div>
          <CampusTextArea label="Address" autoComplete="street-address" maxLength={500} {...register("address")}
            aria-invalid={Boolean(errors.address)} aria-describedby={errors.address && addressId} />
          {errors.address && <p id={addressId} className="text-sm text-destructive">{errors.address.message}</p>}
        </div>
        <div>
          <CampusTextArea label="Help and support" maxLength={4000} {...register("helpAndSupport")}
            aria-invalid={Boolean(errors.helpAndSupport)} aria-describedby={errors.helpAndSupport && helpId} />
          {errors.helpAndSupport && <p id={helpId} className="text-sm text-destructive">{errors.helpAndSupport.message}</p>}
        </div>
        <fieldset className="grid min-w-0 gap-3">
          <legend className="mb-2 font-semibold">Social links</legend>
          {socials.fields.length === 0 && <StatusNotice>No social links added.</StatusNotice>}
          {socials.fields.map(({ id }, index) => (
            <div key={id} className="grid items-end gap-2 sm:grid-cols-[1fr_2fr_auto]">
              <InputField label="Social link label" maxLength={50} {...register(`socialLinks.${index}.label`)}
                error={errors.socialLinks?.[index]?.label?.message} />
              <InputField label="Social link URL" type="url" maxLength={500} {...register(`socialLinks.${index}.url`)}
                error={errors.socialLinks?.[index]?.url?.message} />
              <Button variant="outline" aria-label={`Remove social link ${index + 1}`} onClick={() => socials.remove(index)}>Remove</Button>
            </div>
          ))}
          <Button className="w-fit" variant="outline" disabled={socials.fields.length >= 8}
            onClick={() => socials.append({ label: "", url: "" })}>Add social link</Button>
        </fieldset>
      </fieldset>
      {mutation.isError && <ErrorNotice>{errorMessage(mutation.error, "Contact details could not be saved.")}</ErrorNotice>}
      {mutation.isSuccess && !isDirty && <StatusNotice>Contact details saved.</StatusNotice>}
      <Button className="w-fit" type="submit" disabled={mutation.isPending || !isDirty}>
        {mutation.isPending ? "Saving…" : "Save contact details"}
      </Button>
    </form>
  );
}

function CampusAdminPage({ user }: PortalPageProps) {
  const directory = useDirectory(user);
  return (
    <div className="academic-page">
      <PageHeading title="Campus settings" />
      <CampusModuleSettings user={user} />
      <StudentServiceSettings user={user} />
      <section className="academic-card" aria-labelledby="institute-contact-heading">
        <h2 id="institute-contact-heading">Institute contact details</h2>
        <LoadState busy={directory.isPending} error={directory.error} onRetry={() => void directory.refetch()} label="institute contact details" />
        {directory.data && <DirectoryForm user={user} initial={directory.data.directory} />}
      </section>
    </div>
  );
}

function CollegeDirectory({ name, directory }: DirectoryResponse) {
  const { logo, email, phone, address, website, helpAndSupport, socialLinks } = directory;
  const hasContactDetails = Boolean(email || phone || address || website);
  return (
    <>
      <section className="academic-card campus-college-directory" aria-labelledby="college-name">
        <header>
          {logo ? <img src={logo} alt="" referrerPolicy="no-referrer" className="max-h-20 w-fit max-w-full object-contain" /> :
            <span className="portal-icon-tile"><Building2 aria-hidden="true" /></span>}
          <h2 id="college-name">{name}</h2>
        </header>
        {hasContactDetails ? (
          <address className="campus-directory-contacts">
            {address && <p className="whitespace-pre-line break-words"><MapPin aria-hidden="true" />{address}</p>}
            {email && <a className={linkClass} href={`mailto:${email}`}><Mail aria-hidden="true" />{email}</a>}
            {phone && <a className={linkClass} href={`tel:${phone}`}><Phone aria-hidden="true" />{phone}</a>}
            {website && <a className={linkClass} href={website} rel="noreferrer"><Globe aria-hidden="true" />Institute website</a>}
          </address>
        ) : <EmptyState icon={ContactRound}>No institute contact details have been published.</EmptyState>}
      </section>
      {(helpAndSupport || socialLinks.length > 0) && <section className="academic-card" aria-labelledby="college-support">
        <h2 className="campus-card-title" id="college-support"><span className="portal-icon-tile"><LifeBuoy aria-hidden="true" /></span>Help and support</h2>
        <SupportDetails directory={directory} />
      </section>}
    </>
  );
}

function SupportDetails({ directory: { helpAndSupport, socialLinks } }: { directory: InstituteDirectory }) {
  return <>
    {helpAndSupport && <p className="whitespace-pre-line break-words">{helpAndSupport}</p>}
    {socialLinks.length > 0 && <div className="grid gap-2">
      <h3 className="font-semibold">Social links</h3>
      <ul className="campus-social-links">{socialLinks.map(({ label, url }, index) => (
        <li key={`${url}-${index}`}><a className={linkClass} href={url} rel="noreferrer">{label}<ArrowUpRight aria-hidden="true" /></a></li>
      ))}</ul>
    </div>}
  </>;
}

export function ProfileCollegeSupport({ user }: { user: AuthUser }) {
  const query = useDirectory(user);
  return (
    <section className="academic-card" aria-labelledby="profile-college-support">
      <h2 className="campus-card-title" id="profile-college-support" tabIndex={-1}><span className="portal-icon-tile"><LifeBuoy aria-hidden="true" /></span>Help and support</h2>
      <LoadState busy={query.isPending} error={query.error} onRetry={() => void query.refetch()} label="college support" />
      {query.data && <SupportDetails directory={query.data.directory} />}
      <Link className={linkClass} to={`/${collegeContactPage.path}`}>Open college contact details</Link>
    </section>
  );
}

function CollegeContactPage({ user }: PortalPageProps) {
  const query = useDirectory(user);
  return (
    <div className="academic-page">
      <PageHeading title="College contact" />
      <LoadState busy={query.isPending} error={query.error} onRetry={() => void query.refetch()} label="college contact details" />
      {query.data && <CollegeDirectory {...query.data} />}
    </div>
  );
}

export const campusAdminPage: PortalPage = {
  path: "campus-settings", label: "Campus settings", icon: PanelsTopLeft, Component: CampusAdminPage, roles: ["admin"],
};

export const collegeContactPage: PortalPage = {
  path: "college-contact", label: "College contact", icon: ContactRound, Component: CollegeContactPage, roles: ["student"],
};
