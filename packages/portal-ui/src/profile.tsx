import { profileUpdateSchema, type AcademicProfile, type AuthUser } from "@instiora/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BookUser, ContactRound, GraduationCap, UserRound } from "lucide-react";
import { useForm } from "react-hook-form";
import type { z } from "zod";
import { formatDate, LoadState, PageHeading, useAcademicQuery } from "./academic-ui";
import { academicRequest, errorMessage, type Portal } from "./auth-api";
import { ProfileCollegeSupport } from "./campus-settings";
import { Button, ErrorNotice, InputField, StatusNotice, TextAreaField } from "./controls";
import { NotificationPreferences } from "./notification-settings";
import { Avatar } from "./primitives";
import { ProfileMethods } from "./profile-methods";

type ContactValues = { mobile: string; address: string };

function contactValues({ mobile, address }: AcademicProfile): ContactValues {
  return { mobile: mobile ?? "", address: address ?? "" };
}

function ContactForm({ user, profile }: { user: AuthUser; profile: AcademicProfile }) {
  const client = useQueryClient();
  const form = useForm<ContactValues>({ defaultValues: contactValues(profile) });
  const mutation = useMutation({
    mutationFn: (body: z.output<typeof profileUpdateSchema>) =>
      academicRequest<AcademicProfile>(user, "/api/academics/profile", { method: "PATCH", body }),
    onSuccess: (updatedProfile) => {
      client.setQueryData(["portal", user.id, "profile", {}], updatedProfile);
      form.reset(contactValues(updatedProfile));
    },
  });
  const { dirtyFields, errors, isDirty } = form.formState;
  const submit = form.handleSubmit((values) => {
    if (mutation.isPending || !isDirty) return;
    const result = profileUpdateSchema.safeParse({
      ...(dirtyFields.mobile ? { mobile: values.mobile.trim() || null } : {}),
      ...(dirtyFields.address ? { address: values.address.trim() || null } : {}),
    });
    if (!result.success) {
      const { mobile, address } = result.error.flatten().fieldErrors;
      if (mobile?.[0]) form.setError("mobile", { message: mobile[0] });
      if (address?.[0]) form.setError("address", { message: address[0] });
      return;
    }
    mutation.mutate(result.data);
  });

  return (
    <section className="academic-card" aria-labelledby="contact-heading">
      <h2 id="contact-heading" className="campus-card-title"><span className="portal-icon-tile"><ContactRound aria-hidden="true" /></span>Contact details</h2>
      <form className="grid gap-4" noValidate onSubmit={submit}>
        <InputField {...form.register("mobile")} label="Mobile" type="tel" autoComplete="tel" maxLength={30}
          disabled={mutation.isPending} error={errors.mobile?.message} />
        <TextAreaField {...form.register("address")} label="Address" rows={3} maxLength={500}
          autoComplete="street-address" disabled={mutation.isPending} error={errors.address?.message} />
        {mutation.isError && <ErrorNotice>{errorMessage(mutation.error, "Contact details could not be saved.")}</ErrorNotice>}
        {mutation.isSuccess && !isDirty && <StatusNotice>Contact details saved.</StatusNotice>}
        <Button className="w-fit" type="submit" disabled={mutation.isPending || !isDirty}>
          {mutation.isPending ? "Saving…" : "Save contact details"}
        </Button>
      </form>
    </section>
  );
}

type ProfileField = readonly [label: string, value: string | number | null | undefined];

function ProfileFields({ fields }: { fields: ProfileField[] }) {
  return <dl className="academic-details">
    {fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? "—"}</dd></div>)}
  </dl>;
}

function ProfileDetails({ profile }: { profile: AcademicProfile }) {
  const role = profile.role.charAt(0).toUpperCase() + profile.role.slice(1);
  const account: ProfileField[] = [
    ["Name", profile.displayName],
    ["Username", profile.username],
    ["Email", profile.email],
    ["Role", role],
  ];
  if (profile.role !== "student") return (
    <section className="academic-card" aria-labelledby="profile-details-heading">
      <h2 id="profile-details-heading">Account details</h2>
      <ProfileFields fields={account} />
    </section>
  );
  const academic: ProfileField[] = [
    ["Admission number", profile.admissionNo],
    ["Roll number", profile.rollNo],
    ["Enrollment ID", profile.enrollmentId],
    ["Batch", profile.batchName],
    ["Section", profile.section],
    ["Year", profile.year],
  ];
  const personal: ProfileField[] = [
    ["Date of birth", profile.dob ? formatDate(profile.dob) : undefined],
    ["Father’s name", profile.fatherName],
    ["Mother’s name", profile.motherName],
    ["Guardian’s name", profile.guardianName],
    ["Guardian’s mobile", profile.guardianMobile],
  ];

  return (
    <>
      <header className="portal-card campus-profile-summary">
        <Avatar name={profile.displayName} />
        <div className="min-w-0">
          <p className="portal-eyebrow">{role}</p>
          <h2>{profile.displayName}</h2>
        </div>
        <span className="campus-profile-id"><GraduationCap aria-hidden="true" />{profile.username}</span>
      </header>
      <div className="academic-grid campus-profile-details">
        <section className="academic-card" aria-labelledby="profile-details-heading">
          <h2 className="campus-card-title" id="profile-details-heading"><span className="portal-icon-tile"><BookUser aria-hidden="true" /></span>Account details</h2>
          <ProfileFields fields={account} />
        </section>
        <section className="academic-card" aria-labelledby="academic-details-heading">
          <h2 className="campus-card-title" id="academic-details-heading"><span className="portal-icon-tile"><GraduationCap aria-hidden="true" /></span>Academic details</h2>
          <ProfileFields fields={academic} />
        </section>
        <section className="academic-card" aria-labelledby="personal-details-heading">
          <h2 className="campus-card-title" id="personal-details-heading"><span className="portal-icon-tile"><UserRound aria-hidden="true" /></span>Personal details</h2>
          <ProfileFields fields={personal} />
        </section>
      </div>
    </>
  );
}

export function ProfilePage({ portal, user, onSession }: { portal: Portal; user: AuthUser; onSession: (user: AuthUser) => void }) {
  const profile = useAcademicQuery<AcademicProfile>(user, "profile");

  return (
    <div className="academic-page campus-profile">
      <PageHeading title="Profile & settings" />
      <LoadState busy={profile.isPending} error={profile.error} onRetry={() => void profile.refetch()} label="your profile" />
      {profile.data && <ProfileDetails profile={profile.data} />}
      <div className="academic-grid">
        {profile.data?.role === "student" && <ContactForm user={user} profile={profile.data} />}
        <ProfileMethods portal={portal} user={user} onSession={onSession} />
        <NotificationPreferences user={user} />
        {portal === "student" && <ProfileCollegeSupport user={user} />}
      </div>
    </div>
  );
}
