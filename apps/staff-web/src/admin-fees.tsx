import {
  Button, ErrorNotice, errorMessage, FeeDownload, FeeInstallments, feeKey, feeMethodLabels, feeMoney,
  FeePayments, feeRequest, FeeTotalsView, InputField, StatusNotice, type PortalPageProps,
} from "@instiora/portal-ui";
import {
  feeDemandCreateSchema, feeDemandUpdateSchema, feeInstructionsSchema, feePaymentCreateSchema, feePaymentMethods,
  feePaymentReverseSchema, feeStructureCreateSchema, feeStructureUpdateSchema, objectIdSchema,
  type AcademicPage, type AcademicProfile, type AcademicTerm, type AuthUser,
  type FeeDemand, type FeeDemandDetail, type FeeInstructions, type FeePayment, type FeeStructure,
} from "@instiora/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useId, useState, type FormEvent } from "react";
import { useFieldArray, useForm, type UseFormReturn } from "react-hook-form";
import { Link, useSearchParams } from "react-router-dom";
import { PageHeader } from "./staff-layout";
import { dateLabel, localDate, panelClass, QueryContent, SelectField, TablePage, useCatalog } from "./staff-ui";

function useFeeMutation(user: AuthUser) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: "POST" | "PATCH" | "PUT"; body: object }) =>
      feeRequest<unknown>(user, path, { method, body }),
    onSuccess: () => client.invalidateQueries({ queryKey: feeKey(user) }),
  });
}

function minorUnits(value: string) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) return NaN;
  const [whole, fractional = ""] = value.split(".");
  return Number(whole) * 100 + Number(fractional.padEnd(2, "0"));
}

type DemandFields = { studentId: string; termId: string; title: string; installments: { dueOn: string; amount: string }[] };
const blankInstallment = { dueOn: "", amount: "" };
const amountInput = ({ dueOn, amount }: { dueOn: string; amount: number }) => ({ dueOn, amount: (amount / 100).toFixed(2) });
const amountOutput = ({ dueOn, amount }: DemandFields["installments"][number]) => ({ dueOn, amount: minorUnits(amount) });

function InstallmentFields({ form }: { form: UseFormReturn<DemandFields> }) {
  const installments = useFieldArray({ name: "installments", control: form.control });
  return <>
    {installments.fields.map((field, index) => (
      <fieldset className="grid items-end gap-2 rounded-md border border-border p-3 sm:grid-cols-[1fr_1fr_auto]" key={field.id}>
        <legend className="px-1 text-sm font-medium">Installment {index + 1}</legend>
        <InputField label="Due date" type="date" required {...form.register(`installments.${index}.dueOn`)} />
        <InputField label="Amount (INR)" inputMode="decimal" required {...form.register(`installments.${index}.amount`)} />
        <Button variant="outline" disabled={installments.fields.length === 1} onClick={() => installments.remove(index)}
          aria-label={`Remove installment ${index + 1}`}>Remove</Button>
      </fieldset>
    ))}
    <Button className="w-fit" variant="outline" disabled={installments.fields.length >= 100}
      onClick={() => installments.append(blankInstallment)}>Add installment</Button>
  </>;
}

function DemandForm({ user, demand, structure, onDone }: {
  user: AuthUser; demand?: FeeDemand; structure?: FeeStructure; onDone: () => void;
}) {
  const [validation, setValidation] = useState("");
  const students = useCatalog<AcademicProfile>(user, "students", undefined, !demand);
  const terms = useCatalog<AcademicTerm>(user, "terms", undefined, !demand);
  const form = useForm<DemandFields>({
    defaultValues: {
      studentId: demand?.studentId ?? "", termId: demand?.termId ?? "", title: (demand ?? structure)?.title ?? "",
      installments: (demand ?? structure)?.installments.map(amountInput) ?? [blankInstallment],
    },
  });
  const save = useFeeMutation(user);
  const submit = form.handleSubmit(({ studentId, termId, title, installments }) => {
    const fields = { title, installments: installments.map(amountOutput) };
    const parsed = demand ? feeDemandUpdateSchema.safeParse(fields)
      : feeDemandCreateSchema.safeParse({ ...fields, studentId, termId, structureId: structure?.id });
    if (!parsed.success) { setValidation(parsed.error.issues[0]?.message ?? "Review the demand fields."); return; }
    setValidation("");
    save.mutate({
      path: demand ? `/admin/demands/${demand.id}` : "/admin/demands",
      method: demand ? "PATCH" : "POST", body: parsed.data,
    }, { onSuccess: onDone });
  });
  return (
    <form className="grid gap-4" onSubmit={submit}>
      <fieldset className="grid gap-4" disabled={save.isPending}>
        {structure && <p className="text-sm text-muted-foreground">Based on the {structure.title} fee structure.</p>}
        {!demand && <div className="grid gap-3 sm:grid-cols-2">
          <QueryContent query={students} loading="Loading students…" error="Students could not be loaded.">
            {(items) => <SelectField label="Student" required placeholder="Select student" {...form.register("studentId")}
              options={items.map((item) => ({ value: item.id, label: `${item.displayName} (${item.username})` }))} />}
          </QueryContent>
          <QueryContent query={terms} loading="Loading terms…" error="Terms could not be loaded.">
            {(items) => <SelectField label="Demand term" required placeholder="Select term" {...form.register("termId")}
              options={items.map((item) => ({ value: item.id, label: item.name }))} />}
          </QueryContent>
        </div>}
        <InputField label="Demand title" maxLength={120} required {...form.register("title")} />
        <InstallmentFields form={form} />
      </fieldset>
      {validation && <ErrorNotice>{validation}</ErrorNotice>}
      {save.isError && <ErrorNotice>{errorMessage(save.error, "Could not save the fee demand.")}</ErrorNotice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={save.isPending || (!demand && (!students.data?.length || !terms.data?.length))}>
          {save.isPending ? "Saving…" : "Save demand"}
        </Button>
        <Button variant="outline" onClick={onDone} disabled={save.isPending}>Cancel</Button>
      </div>
    </form>
  );
}

function StructureForm({ user, structure, onDone }: {
  user: AuthUser; structure?: FeeStructure; onDone: () => void;
}) {
  const [validation, setValidation] = useState("");
  const form = useForm<DemandFields>({
    defaultValues: { title: structure?.title ?? "", installments: structure?.installments.map(amountInput) ?? [blankInstallment] },
  });
  const save = useFeeMutation(user);
  const submit = form.handleSubmit(({ title, installments }) => {
    const schema = structure ? feeStructureUpdateSchema : feeStructureCreateSchema;
    const parsed = schema.safeParse({ title, installments: installments.map(amountOutput) });
    if (!parsed.success) { setValidation(parsed.error.issues[0]?.message ?? "Review the fee structure fields."); return; }
    setValidation("");
    save.mutate({ path: structure ? `/admin/structures/${structure.id}` : "/admin/structures",
      method: structure ? "PATCH" : "POST", body: parsed.data }, { onSuccess: onDone });
  });
  return <form className="grid gap-4" onSubmit={submit}>
    <fieldset className="grid gap-4" disabled={save.isPending}>
      <InputField label="Structure title" maxLength={120} required {...form.register("title")} />
      <InstallmentFields form={form} />
    </fieldset>
    {validation && <ErrorNotice>{validation}</ErrorNotice>}
    {save.isError && <ErrorNotice>{errorMessage(save.error, "Could not save the fee structure.")}</ErrorNotice>}
    <div className="flex gap-2">
      <Button type="submit" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save fee structure"}</Button>
      <Button variant="outline" onClick={onDone} disabled={save.isPending}>Cancel</Button>
    </div>
  </form>;
}

function Structures({ user, onUse }: { user: AuthUser; onUse: (structure: FeeStructure) => void }) {
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<FeeStructure | "new">();
  const list = useQuery({
    queryKey: [...feeKey(user), "structures", page],
    queryFn: ({ signal }) => feeRequest<AcademicPage<FeeStructure>>(user, `/admin/structures?page=${page}`, { signal }),
  });
  const columns: ColumnDef<FeeStructure>[] = [
    { accessorKey: "title", header: "Fee structure" },
    { header: "Installments", cell: ({ row }) => row.original.installments.length },
    { header: "Total", cell: ({ row }) => feeMoney(row.original.amount) },
    { header: "Actions", cell: ({ row: { original } }) => <div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={() => setEditing(original)} disabled={Boolean(editing)}>Edit</Button>
      <Button variant="outline" onClick={() => onUse(original)}>Use for demand</Button>
    </div> },
  ];
  return <section className={`${panelClass} grid gap-4`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-xl font-semibold">Fee structures</h2>
      {!editing && <Button variant="outline" onClick={() => setEditing("new")}>New fee structure</Button>}
    </div>
    {editing && <StructureForm user={user} key={editing === "new" ? editing : editing.id}
      structure={editing === "new" ? undefined : editing} onDone={() => setEditing(undefined)} />}
    <QueryContent query={list} loading="Loading fee structures…" error="Could not load fee structures.">
      {(data) => <TablePage data={data} columns={columns} label="Fee structures" empty="No fee structures have been created." onPage={setPage} />}
    </QueryContent>
  </section>;
}

function PaymentForm({ user, demand, onDone }: { user: AuthUser; demand: FeeDemand; onDone: () => void }) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [validation, setValidation] = useState("");
  const save = useFeeMutation(user);
  const installmentChoices = demand.installments.filter(({ pending }) => pending > 0);
  if (!installmentChoices.length) return <StatusNotice>This demand has no outstanding installments.</StatusNotice>;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const parsed = feePaymentCreateSchema.safeParse({
      installmentId: values.get("installment"), amount: minorUnits(String(values.get("amount"))),
      paidOn: values.get("date"), method: values.get("method"),
      reference: String(values.get("reference")).trim() || undefined, idempotencyKey,
    });
    if (!parsed.success) { setValidation(parsed.error.issues[0]?.message ?? "Review the payment fields."); return; }
    setValidation("");
    save.mutate({ path: `/admin/demands/${demand.id}/payments`, method: "POST", body: parsed.data }, { onSuccess: onDone });
  }
  return (
    <form className="grid gap-3" onSubmit={submit}>
      <fieldset className="grid gap-3 sm:grid-cols-2" disabled={save.isPending}>
        <SelectField label="Installment" name="installment" required placeholder="Select installment"
          options={installmentChoices.map((item) => ({ value: item.id, label: `${dateLabel(item.dueOn)} · ${feeMoney(item.pending)} pending` }))} />
        <InputField label="Payment amount (INR)" inputMode="decimal" name="amount" required />
        <InputField label="Payment date" type="date" name="date" defaultValue={localDate()} required />
        <SelectField label="Payment method" name="method" options={feePaymentMethods.map((value) => ({ value, label: feeMethodLabels[value] }))} />
        <InputField label="Reference" name="reference" maxLength={200} />
      </fieldset>
      {validation && <ErrorNotice>{validation}</ErrorNotice>}
      {save.isError && <ErrorNotice>{errorMessage(save.error, "Could not record the payment.")}</ErrorNotice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={save.isPending}>{save.isPending ? "Recording…" : "Record offline payment"}</Button>
        <Button variant="outline" onClick={onDone} disabled={save.isPending}>Cancel</Button>
      </div>
    </form>
  );
}

function ReversalForm({ user, payment }: { user: AuthUser; payment: FeePayment }) {
  const [open, setOpen] = useState(false);
  const [validation, setValidation] = useState("");
  const save = useFeeMutation(user);
  if (!open) return <Button variant="outline" onClick={() => setOpen(true)}>Reverse payment</Button>;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = feePaymentReverseSchema.safeParse({ reason: new FormData(event.currentTarget).get("reason") });
    if (!parsed.success) { setValidation(parsed.error.issues[0]?.message ?? "Enter a reversal reason."); return; }
    setValidation("");
    save.mutate({ path: `/admin/payments/${payment.id}/reverse`, method: "POST", body: parsed.data }, { onSuccess: () => setOpen(false) });
  }
  return (
    <form className="grid min-w-52 gap-2" onSubmit={submit}>
      <InputField label="Reversal reason" name="reason" maxLength={500} required disabled={save.isPending} />
      {validation && <ErrorNotice>{validation}</ErrorNotice>}
      {save.isError && <ErrorNotice>{errorMessage(save.error, "Could not reverse the payment.")}</ErrorNotice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={save.isPending}>Confirm reversal</Button>
        <Button variant="outline" onClick={() => setOpen(false)} disabled={save.isPending}>Cancel</Button>
      </div>
    </form>
  );
}

const demandsColumns: ColumnDef<FeeDemand>[] = [
  { header: "Demand", cell: ({ row: { original } }) => <Link className="font-semibold text-primary underline" to={`/fees?demand=${original.id}`}>{original.title}</Link> },
  { accessorKey: "studentName", header: "Student" },
  { header: "Total", cell: ({ row }) => feeMoney(row.original.amount) },
  { header: "Pending", cell: ({ row }) => feeMoney(row.original.pending) },
];

function DemandDetails({ user, id }: { user: AuthUser; id: string }) {
  const [page, setPage] = useState(1);
  const [action, setAction] = useState<"edit" | "pay">();
  const detail = useQuery({
    queryKey: [...feeKey(user), "demand", id, page],
    queryFn: ({ signal }) => feeRequest<FeeDemandDetail>(user, `/admin/demands/${id}?page=${page}`, { signal }),
  });
  return (
    <QueryContent query={detail} loading="Loading fee demand…" error="Could not load the fee demand.">
      {({ demand, payments }) => <>
        <section className={`${panelClass} grid gap-4`}>
          <div><h2 className="text-xl font-semibold">{demand.title}</h2><p>{demand.studentName}</p></div>
          <FeeTotalsView totals={demand} /><FeeInstallments demand={demand} />
          {!action && <div className="flex flex-wrap gap-2">
            {!payments.total && <Button variant="outline" onClick={() => setAction("edit")}>Edit demand</Button>}
            {demand.pending > 0 && <Button onClick={() => setAction("pay")}>Record payment</Button>}
          </div>}
          {action === "edit" && <DemandForm user={user} demand={demand} onDone={() => setAction(undefined)} />}
          {action === "pay" && <PaymentForm user={user} demand={demand} onDone={() => { setPage(1); setAction(undefined); }} />}
        </section>
        <section className={`${panelClass} grid gap-4`}>
          <h2 className="text-xl font-semibold">Payment history</h2>
          <FeePayments user={user} payments={payments.items}
            renderAction={(payment) => !payment.reversalOf && !payment.reversedAt && <ReversalForm user={user} payment={payment} />} />
          {(payments.total > payments.limit || page > 1) && <nav className="flex gap-2" aria-label="Payment pages">
            <Button variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
            <Button variant="outline" disabled={page * payments.limit >= payments.total} onClick={() => setPage(page + 1)}>Next</Button>
          </nav>}
        </section>
      </>}
    </QueryContent>
  );
}

function InstructionsForm({ user, text }: { user: AuthUser; text: string }) {
  const id = useId();
  const save = useFeeMutation(user);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = feeInstructionsSchema.safeParse({ text: new FormData(event.currentTarget).get("instructions") });
    if (parsed.success) save.mutate({ path: "/admin/instructions", method: "PUT", body: parsed.data });
  }
  return (
    <form className="grid gap-2" onSubmit={submit}>
      <label htmlFor={id} className="text-sm font-medium">Instructions shown in the Student Portal</label>
      <textarea className="academic-input" name="instructions" id={id} defaultValue={text} rows={4} maxLength={4_000} disabled={save.isPending} />
      {save.isError && <ErrorNotice>{errorMessage(save.error, "Could not save payment instructions.")}</ErrorNotice>}
      {save.isSuccess && <StatusNotice>Payment instructions saved.</StatusNotice>}
      <Button className="w-fit" type="submit" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save instructions"}</Button>
    </form>
  );
}

export default function AdminFees({ user }: PortalPageProps) {
  const [search] = useSearchParams();
  const parsed = objectIdSchema.safeParse(search.get("demand"));
  const id = parsed.success ? parsed.data : undefined;
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState<FeeStructure | "new">();
  const demands = useQuery({
    queryKey: [...feeKey(user), "demands", page], enabled: !id,
    queryFn: ({ signal }) => feeRequest<AcademicPage<FeeDemand>>(user, `/admin/demands?page=${page}`, { signal }),
  });
  const instructions = useQuery({
    queryKey: [...feeKey(user), "instructions"], enabled: !id,
    queryFn: ({ signal }) => feeRequest<FeeInstructions>(user, "/admin/instructions", { signal }),
  });
  return (
    <div className="grid gap-6">
      <PageHeader title="Fees">Issue demands, record offline payments, and export fee reports.</PageHeader>
      {id ? <>
        <Link className="w-fit text-primary underline" to="/fees">Back to fee demands</Link>
        <DemandDetails user={user} id={id} key={id} />
      </> : <>
        <section className={`${panelClass} grid gap-4`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xl font-semibold" id="fee-demands" tabIndex={-1}>Fee demands</h2>
            {!creating && <Button onClick={() => setCreating("new")}>New demand</Button>}
          </div>
          {creating && <DemandForm user={user} key={creating === "new" ? creating : creating.id}
            structure={creating === "new" ? undefined : creating} onDone={() => { setCreating(undefined); setPage(1); }} />}
          <QueryContent query={demands} loading="Loading fee demands…" error="Could not load fee demands.">
            {(data) => <TablePage data={data} columns={demandsColumns} label="Fee demands" empty="No fee demands have been issued." onPage={setPage} />}
          </QueryContent>
        </section>
        <Structures user={user} onUse={(structure) => {
          setCreating(structure);
          document.getElementById("fee-demands")?.focus();
        }} />
        <section className={`${panelClass} grid gap-4`}><h2 className="text-xl font-semibold">Payment instructions</h2>
          <QueryContent query={instructions} loading="Loading payment instructions…" error="Could not load payment instructions.">
            {({ text }) => <InstructionsForm user={user} text={text} />}
          </QueryContent>
        </section>
        <section className={`${panelClass} grid gap-4`}><h2 className="text-xl font-semibold">Fee reports</h2>
          <div className="flex flex-wrap gap-2">
            <FeeDownload user={user} path="/admin/reports/pending.csv" filename="pending-fees.csv" label="Pending balances CSV" />
            <FeeDownload user={user} path="/admin/reports/payments.csv" filename="payments.csv" label="Payment ledger CSV" />
          </div>
        </section>
      </>}
    </div>
  );
}
