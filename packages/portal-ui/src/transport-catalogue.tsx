import { zodResolver } from "@hookform/resolvers/zod";
import {
  transportRouteSchema, transportStopSchema, transportVehicleSchema,
  type AuthUser, type TransportRoute, type TransportStop, type TransportVehicle,
} from "@instiora/shared";
import { useState, type ReactNode } from "react";
import { Controller, useForm } from "react-hook-form";
import type { z } from "zod";
import { Button, InputField, StatusNotice } from "./controls";
import { TransportFormActions, TransportList, TransportRecordPicker, useTransportWrite } from "./transport-ui";

type EditorProps<Row> = { user: AuthUser; row?: Row; onClose: () => void; onSaved: () => void };

function ActiveControl({ active }: { active: boolean }) {
  return <span className="academic-chip">{active ? "Active" : "Inactive"}</span>;
}

function ActiveField({ children }: { children: ReactNode }) {
  return <label className="flex w-fit items-center gap-2 text-sm font-medium">{children} Active</label>;
}

function CatalogueCard({ title, details, active, actions }: { title: string; details: string; active: boolean; actions: ReactNode }) {
  return (
    <article className="academic-card">
      <header className="academic-card-heading">
        <div className="min-w-0 break-words"><h3 className="font-semibold">{title}</h3><p>{details}</p></div>
        <ActiveControl active={active} />
      </header>
      <div className="flex flex-wrap gap-2">{actions}</div>
    </article>
  );
}

function VehicleForm({ user, row, onClose, onSaved }: EditorProps<TransportVehicle>) {
  const method = row ? "PATCH" : "POST";
  const mutation = useTransportWrite(user, row ? `vehicles/${row.id}` : "vehicles", method, onSaved);
  const { register, handleSubmit, formState: { errors } } = useForm<z.input<typeof transportVehicleSchema>, unknown, z.output<typeof transportVehicleSchema>>({
    resolver: zodResolver(transportVehicleSchema),
    defaultValues: { label: row?.label ?? "", registrationNo: row?.registrationNo ?? "", active: row?.active ?? true },
  });
  return (
    <form className="academic-card" onSubmit={handleSubmit((value) => mutation.mutate(value))}>
      <h3 className="font-semibold">{row ? "Edit vehicle" : "Add vehicle"}</h3>
      <InputField label="Vehicle label" maxLength={100} required {...register("label")} error={errors.label?.message} />
      <InputField label="Registration number" maxLength={30} required {...register("registrationNo")} error={errors.registrationNo?.message} />
      <ActiveField><input type="checkbox" {...register("active")} /></ActiveField>
      <TransportFormActions label="Save vehicle" busy={mutation.isPending} error={mutation.error} onCancel={onClose} />
    </form>
  );
}

export function TransportVehicles({ user }: { user: AuthUser }) {
  const [editor, setEditor] = useState<TransportVehicle | "new">();
  const [saved, setSaved] = useState(false);
  function open(next: TransportVehicle | "new") { setEditor(next); setSaved(false); }
  return (
    <section className="grid gap-4" aria-labelledby="transport-vehicles">
      <h2 id="transport-vehicles" className="text-xl font-semibold">Vehicles</h2>
      <Button className="w-fit" variant="outline" disabled={Boolean(editor)} onClick={() => open("new")}>Add vehicle</Button>
      {editor && <VehicleForm key={editor === "new" ? editor : editor.id} user={user} row={editor === "new" ? undefined : editor}
        onClose={() => setEditor(undefined)} onSaved={() => { setEditor(undefined); setSaved(true); }} />}
      {saved && <StatusNotice>Vehicle saved.</StatusNotice>}
      <TransportList<TransportVehicle> user={user} resource="vehicles" singular="vehicles" empty="No vehicles have been added."
        render={(row) => <CatalogueCard title={row.label} details={row.registrationNo} active={row.active}
          actions={<Button variant="outline" disabled={Boolean(editor)} onClick={() => open(row)} aria-label={`Edit vehicle ${row.label}`}>Edit</Button>} />} />
    </section>
  );
}

function RouteForm({ user, row, onClose, onSaved }: EditorProps<TransportRoute>) {
  const mutation = useTransportWrite(user, row ? `routes/${row.id}` : "routes", row ? "PATCH" : "POST", onSaved);
  const { control, register, handleSubmit, formState: { errors } } = useForm<z.input<typeof transportRouteSchema>, unknown, z.output<typeof transportRouteSchema>>({
    resolver: zodResolver(transportRouteSchema),
    defaultValues: { name: row?.name ?? "", code: row?.code ?? "", vehicleId: row?.vehicleId ?? "", active: row?.active ?? true },
  });
  return (
    <form className="academic-card" onSubmit={handleSubmit((value) => mutation.mutate(value))}>
      <h3 className="font-semibold">{row ? "Edit route" : "Add route"}</h3>
      <InputField label="Route name" maxLength={100} required {...register("name")} error={errors.name?.message} />
      <InputField label="Route code" maxLength={30} required {...register("code")} error={errors.code?.message} />
      <Controller control={control} name="vehicleId" render={({ field: { value, onChange } }) => (
        <TransportRecordPicker<TransportVehicle> user={user} resource="vehicles" label="Vehicle" value={value} onChange={onChange}
          format={({ label, registrationNo }) => `${label} · ${registrationNo}`} error={errors.vehicleId?.message} />
      )} />
      <ActiveField><input type="checkbox" {...register("active")} /></ActiveField>
      <TransportFormActions label="Save route" busy={mutation.isPending} error={mutation.error} onCancel={onClose} />
    </form>
  );
}

function StopForm({ user, row, onClose, onSaved, route }: EditorProps<TransportStop> & { route: TransportRoute }) {
  const base = `routes/${route.id}/stops`;
  const mutation = useTransportWrite(user, row ? `${base}/${row.id}` : base, row ? "PATCH" : "POST", onSaved);
  const { register, handleSubmit, formState: { errors } } = useForm<z.input<typeof transportStopSchema>, unknown, z.output<typeof transportStopSchema>>({
    resolver: zodResolver(transportStopSchema),
    defaultValues: { name: row?.name ?? "", position: row?.position ?? 1, pickupTime: row?.pickupTime ?? "", location: row?.location, active: row?.active ?? true },
  });
  return (
    <form className="academic-card" onSubmit={handleSubmit((value) => mutation.mutate({ ...value, location: value.location ?? (row ? null : undefined) }))}>
      <h3 className="font-semibold">{row ? "Edit stop" : "Add stop"}</h3>
      <InputField label="Stop name" maxLength={120} required {...register("name")} error={errors.name?.message} />
      <div className="grid gap-4 sm:grid-cols-2">
        <InputField label="Stop order" type="number" min={1} max={1000} required {...register("position", { valueAsNumber: true })} error={errors.position?.message} />
        <InputField label="Pickup time" type="time" required {...register("pickupTime")} error={errors.pickupTime?.message} />
      </div>
      <InputField label="Pickup location" maxLength={250} {...register("location", { setValueAs: (value: string) => value.trim() || undefined })} error={errors.location?.message} />
      <ActiveField><input type="checkbox" {...register("active")} /></ActiveField>
      <TransportFormActions label="Save stop" busy={mutation.isPending} error={mutation.error} onCancel={onClose} />
    </form>
  );
}

function RouteStops({ user, route, onClose }: { user: AuthUser; route: TransportRoute; onClose: () => void }) {
  const [editor, setEditor] = useState<TransportStop | "new">();
  const [saved, setSaved] = useState(false);
  function open(next: TransportStop | "new") { setEditor(next); setSaved(false); }
  return (
    <section className="grid gap-4" aria-label={`${route.name} stops`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-semibold">{route.name} stops</h3>
        <Button variant="outline" onClick={onClose}>Close stops</Button>
      </div>
      <Button variant="outline" className="w-fit" disabled={Boolean(editor)} onClick={() => open("new")}>Add stop</Button>
      {editor && <StopForm key={editor === "new" ? editor : editor.id} user={user} route={route} row={editor === "new" ? undefined : editor}
        onClose={() => setEditor(undefined)} onSaved={() => { setEditor(undefined); setSaved(true); }} />}
      {saved && <StatusNotice>Stop saved.</StatusNotice>}
      <TransportList<TransportStop> user={user} resource={`routes/${route.id}/stops`} singular="stops" empty="No stops have been added to this route."
        render={(row) => <CatalogueCard title={row.name} details={`Stop ${row.position} · ${row.pickupTime}${row.location ? ` · ${row.location}` : ""}`} active={row.active}
          actions={<Button variant="outline" disabled={Boolean(editor)} onClick={() => open(row)} aria-label={`Edit stop ${row.name}`}>Edit</Button>} />} />
    </section>
  );
}

export function TransportRoutes({ user }: { user: AuthUser }) {
  const [editor, setEditor] = useState<TransportRoute | "new">();
  const [stops, setStops] = useState<TransportRoute>();
  const [saved, setSaved] = useState(false);
  function open(next: TransportRoute | "new") { setStops(undefined); setEditor(next); setSaved(false); }
  return (
    <section className="grid gap-4" aria-labelledby="transport-routes">
      <h2 id="transport-routes" className="text-xl font-semibold">Routes and stops</h2>
      <Button className="w-fit" variant="outline" disabled={Boolean(editor)} onClick={() => open("new")}>Add route</Button>
      {editor && <RouteForm key={editor === "new" ? editor : editor.id} user={user} row={editor === "new" ? undefined : editor}
        onClose={() => setEditor(undefined)} onSaved={() => { setEditor(undefined); setSaved(true); }} />}
      {saved && <StatusNotice>Route saved.</StatusNotice>}
      {stops && <RouteStops key={stops.id} user={user} route={stops} onClose={() => setStops(undefined)} />}
      <TransportList<TransportRoute> user={user} resource="routes" singular="routes" empty="No routes have been added."
        render={(row) => (
          <CatalogueCard title={row.name} details={row.code} active={row.active} actions={(
            <>
              <Button variant="outline" disabled={Boolean(editor)} onClick={() => open(row)} aria-label={`Edit route ${row.name}`}>Edit</Button>
              <Button variant="outline" disabled={Boolean(editor)} onClick={() => setStops(row)} aria-label={`Manage stops for ${row.name}`}>Manage stops</Button>
            </>
          )} />
        )} />
    </section>
  );
}
