"use client";
import { clientTasksDictionary as copy } from "./dictionary";

import { createContext, useContext, useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button, Input, Popover, PopoverContent, PopoverTrigger, Sheet, SheetContent, SheetFooter, StyledSelect } from "@brightweblabs/ui";
import { CalendarIcon, ListChecks, Trash2 } from "lucide-react";
import type { ProjectTask } from "../../types";
import type { ClientTaskConfigurationInput, ClientTaskWorkbench, StaffClientTask } from "../../client-tasks-contracts";
import { useProjectsUiClient } from "../context";
import { useProjectDetailData } from "../project-detail-data-provider";
import { AppSheetHeader, SheetSection } from "../shared/app-sheet";
import { sheetAccentTextareaClassName, sheetDatePickerButtonClassName, sheetEditControlClassName, sheetFieldLabelClassName } from "../shared/sheet-section";
import { sheetBodyClassName, sheetFooterClassName, sheetShellClassName } from "../constants";
import { ClientTaskResourceMessage, ClientTaskState } from "./task-state";
import { useClientTaskResource } from "./use-client-task-resource";
import { format } from "date-fns";
import { parseIsoDate, toIsoDate } from "../project-detail-create-sheets/date-utils";
import { ProjectCalendar as Calendar } from "../shared/project-calendar";
import { formatClientProjectDate } from "../client/shared";
import { MemberTaskAssignmentFields, useMemberTaskRecipients } from "../task-recipient-fields";

const OPEN_CLIENT_TASK_EVENT = "projects:open-client-task";
export function openClientTaskPanel(projectId: string, taskId: string) {
  window.dispatchEvent(new CustomEvent(OPEN_CLIENT_TASK_EVENT, { detail: { projectId, taskId } }));
}

type Capabilities = ClientTaskWorkbench["capabilities"];
type Action = "create" | "configure" | "publish" | "withdraw" | "return" | "accept" | "delete";
type Mutate = (task: StaffClientTask | null, action: Action, input: object) => Promise<boolean>;

function ClientTaskConfiguration({ task, organizations, milestones, busy, save, cancel, remove }: {
  task: StaffClientTask | null;
  organizations: ClientTaskWorkbench["organizations"];
  milestones: Array<{ id: string; title: string; visibility?: string }>;
  busy: boolean;
  save: (input: ClientTaskConfigurationInput) => Promise<void>;
  cancel: () => void;
  remove?: () => void;
}) {
  const id = useId();
  const [title, setTitle] = useState(task?.clientTitle ?? "");
  const [instructions, setInstructions] = useState(task?.clientInstructions ?? "");
  const recipients = useMemberTaskRecipients(task, organizations);
  const [milestoneId, setMilestoneId] = useState(task?.milestone?.id ?? "");
  const [dueDate, setDueDate] = useState(task?.dueDate ?? "");
  const dueDateValue = parseIsoDate(dueDate);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !title.trim() || !instructions.trim() || !recipients.valid) return;
    void save({
      clientTitle: title.trim(), clientInstructions: instructions.trim(), ...recipients.input,
      milestoneId: milestoneId || null, dueDate: dueDate || null,
    });
  };
  return <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col" data-testid="client-task-configuration">
    <div className={`${sheetBodyClassName} space-y-4`}>
      <fieldset disabled={busy} className="space-y-4">
        <SheetSection title={copy.contentSection} editing bodyClassName="space-y-3 px-4 py-3">
          <div>
            <label className={sheetFieldLabelClassName} htmlFor={`${id}-title`}>{copy.title}</label>
            <Input id={`${id}-title`} className={`mt-1.5 ${sheetEditControlClassName}`} required maxLength={240} value={title} onChange={(event) => setTitle(event.target.value)} />
          </div>
          <div>
            <label className={sheetFieldLabelClassName} htmlFor={`${id}-instructions`}>{copy.instructions}</label>
            <textarea id={`${id}-instructions`} required rows={4} maxLength={20000} className={`${sheetAccentTextareaClassName} mt-1.5`} value={instructions} onChange={(event) => setInstructions(event.target.value)} />
            <p className="mt-1 text-meta text-muted-foreground">{copy.instructionsHint}</p>
          </div>
        </SheetSection>
        <SheetSection title={copy.assignmentSection} editing bodyClassName="space-y-4 px-4 py-3">
          <MemberTaskAssignmentFields recipients={recipients} organizations={organizations} id={id} />
        </SheetSection>
        <SheetSection title={copy.planningSection} editing bodyClassName="space-y-3 px-4 py-3">
          <div>
            <label className={sheetFieldLabelClassName} htmlFor={`${id}-milestone`}>{copy.milestoneOptional}</label>
            <StyledSelect id={`${id}-milestone`} className={`mt-1.5 ${sheetEditControlClassName}`} value={milestoneId} onChange={(event) => setMilestoneId(event.target.value)}>
              <option value="">{copy.noMilestone}</option>
              {milestones.filter((milestone) => milestone.visibility === "client").map((milestone) => <option key={milestone.id} value={milestone.id}>{milestone.title}</option>)}
            </StyledSelect>
          </div>
          <div>
            <label className={sheetFieldLabelClassName} htmlFor={`${id}-due`}>{copy.dueOptional}</label>
            <Popover><PopoverTrigger asChild><Button id={`${id}-due`} type="button" variant="ghost" disabled={busy} className={`mt-1.5 ${sheetDatePickerButtonClassName}`}><CalendarIcon className="mr-2 h-4 w-4" />{dueDateValue ? format(dueDateValue, "dd/MM/yyyy") : copy.selectDate}</Button></PopoverTrigger><PopoverContent className="w-auto p-0" align="start"><Calendar mode="single" captionLayout="dropdown" className="rounded-lg border" selected={dueDateValue} onSelect={(date) => setDueDate(toIsoDate(date))} initialFocus /></PopoverContent></Popover>
          </div>
        </SheetSection>
        {remove ? <Button type="button" variant="link" size="link" className="w-fit p-0 text-body text-[color:var(--destructive)]" disabled={busy} onClick={remove}><Trash2 className="mr-1.5 size-3.5" />{copy.deleteTask}</Button> : null}
        <p role="note" className="text-meta text-muted-foreground">{task?.publication === "published" ? copy.configurePublishedWarning : copy.draftHint}</p>
      </fieldset>
    </div>
    <SheetFooter className={`${sheetFooterClassName} flex-row gap-2`}>
      <Button type="submit" className="flex-1" disabled={busy || !title.trim() || !instructions.trim() || !recipients.valid}>{busy ? copy.saving : task?.publication === "published" ? copy.saveAndWithdraw : copy.saveDraft}</Button>
      <Button type="button" variant="outline" className="flex-1" disabled={busy} onClick={cancel}>{copy.cancel}</Button>
    </SheetFooter>
  </form>;
}

function MemberTaskView({ task, organizations, busy, canShare, canReview, edit, mutate, message }: {
  task: StaffClientTask;
  organizations: ClientTaskWorkbench["organizations"];
  busy: boolean;
  canShare: boolean;
  canReview: boolean;
  edit: () => void;
  mutate: Mutate;
  message: string;
}) {
  const id = useId();
  const [feedback, setFeedback] = useState("");
  const reviewing = canReview && task.publication === "published" && task.workflow === "submitted" && task.submissionSequence !== null;
  const organization = organizations.find((item) => item.id === task.organizationId);
  const audience = task.audienceMode === "all_eligible" ? copy.allEligible : task.selectedProfileIds.map((profileId) => organization?.eligibleClients.find((member) => member.profileId === profileId)?.label).filter(Boolean).join(", ") || copy.selectedCount(task.selectedProfileIds.length);
  return <>
    <div className={`${sheetBodyClassName} space-y-4`}>
      {message ? <p role="alert" className="text-body">{message}</p> : null}
      <SheetSection title={copy.contentSection} bodyClassName="space-y-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2"><ClientTaskState task={task} /><span className="text-meta text-muted-foreground">{task.publication === "published" ? copy.published : task.publication === "draft" ? copy.draftPrivate : copy.withdrawnFromClient}</span></div>
        <div><p className={sheetFieldLabelClassName}>{copy.instructions}</p><p className="mt-1.5 whitespace-pre-wrap text-body">{task.clientInstructions}</p></div>
      </SheetSection>
      {reviewing ? <SheetSection title={copy.reviewSection} bodyClassName="space-y-3 px-4 py-3">
        <section data-testid="client-task-review" className="space-y-3">
          <h3 className="text-title font-semibold">{copy.reviewVersionPrefix}{task.submissionSequence}</h3>
          <p className="text-meta text-muted-foreground">{copy.reviewHint}</p>
          <p className="whitespace-pre-wrap text-body">{task.response || copy.noWrittenResponse}</p>
          <label htmlFor={id} className={sheetFieldLabelClassName}>{copy.feedbackRequired}</label>
          <textarea id={id} value={feedback} rows={3} maxLength={20000} disabled={busy} className={sheetAccentTextareaClassName} onChange={(event) => setFeedback(event.target.value)} />
        </section>
      </SheetSection> : null}
      <SheetSection title={copy.assignmentSection} bodyClassName="space-y-3 px-4 py-3">
        <dl className="space-y-3 text-body">
          <div><dt className={sheetFieldLabelClassName}>{copy.organization}</dt><dd className="mt-1.5">{organization?.name ?? copy.organizationUnavailable}</dd></div>
          <div><dt className={sheetFieldLabelClassName}>{copy.assignmentQuestion}</dt><dd className="mt-1.5">{task.responsibleLabel ?? copy.noResponsible}</dd></div>
        </dl>
        {task.audienceMode === "all_eligible" || task.selectedProfileIds.some((profileId) => profileId !== task.responsibleProfileId) ? <details className="border-t border-border pt-3"><summary className="cursor-pointer text-label font-semibold text-muted-foreground">{copy.additionalAccess}</summary><p className="mt-2 text-body">{audience}</p></details> : null}
      </SheetSection>
      <SheetSection title={copy.planningSection} bodyClassName="px-4 py-3">
        <dl className="grid gap-4 sm:grid-cols-2 text-body">
          <div><dt className={sheetFieldLabelClassName}>{copy.milestone}</dt><dd className="mt-1.5">{task.milestone?.title ?? copy.noMilestone}</dd></div>
          <div><dt className={sheetFieldLabelClassName}>{copy.dueDate}</dt><dd className="mt-1.5">{task.dueDate ? formatClientProjectDate(task.dueDate) : copy.noDueDate}</dd></div>
        </dl>
      </SheetSection>
      {task.submissions.length > 0 ? <SheetSection title={copy.history} bodyClassName="px-4 py-3"><ol className="space-y-4">{task.submissions.map((submission) => <li key={submission.sequence} className="space-y-2 border-b border-border pb-4 last:border-0 last:pb-0"><p className="text-label font-semibold">{copy.versionPrefix}{submission.sequence}</p><p className="text-meta text-muted-foreground">{formatClientProjectDate(submission.submittedAt)}</p><p className="whitespace-pre-wrap text-body">{submission.response || copy.noWrittenResponse}</p>{submission.reviewFeedback ? <p className="whitespace-pre-wrap text-body"><strong>{copy.feedbackPrefix}</strong>{submission.reviewFeedback}</p> : null}</li>)}</ol></SheetSection> : null}
      {canShare ? <details className="border-t border-border pt-3">
        <summary className="cursor-pointer text-label font-semibold text-muted-foreground">{copy.otherActions}</summary>
        <div className="mt-3 space-y-3">
          {reviewing ? <Button type="button" variant="outline" disabled={busy} onClick={edit}>{copy.editConfiguration}</Button> : null}
          {task.publication === "published" ? <>
            <p className="text-meta text-muted-foreground">{copy.withdrawHint}</p>
            <Button type="button" variant="outline" disabled={busy} onClick={() => void mutate(task, "withdraw", {})}>{copy.withdraw}</Button>
          </> : <p className="text-meta text-muted-foreground">{copy.publishHint}</p>}
        </div>
      </details> : null}
    </div>
    {reviewing || canShare ? <SheetFooter className={`${sheetFooterClassName} flex-row gap-2`}>
      {reviewing ? <>
        <Button type="button" variant="outline" className="flex-1" disabled={busy || !feedback.trim()} onClick={() => void mutate(task, "return", { submissionSequence: task.submissionSequence, feedback: feedback.trim() })}>{copy.returnForCorrection}</Button>
        <Button type="button" className="flex-1" disabled={busy} onClick={() => void mutate(task, "accept", { submissionSequence: task.submissionSequence, feedback: feedback.trim() })}>{copy.accept}</Button>
      </> : <>
        {task.publication !== "published" ? <Button type="button" className="flex-1" disabled={busy || !task.clientTitle.trim() || !task.clientInstructions.trim()} onClick={() => void mutate(task, "publish", {})}>{copy.publish}</Button> : null}
        <Button type="button" variant={task.publication === "published" ? "default" : "outline"} className="flex-1" disabled={busy} onClick={edit}>{copy.editConfiguration}</Button>
      </>}
    </SheetFooter> : null}
  </>;
}

type MemberTaskContextValue = {
  resource: ReturnType<typeof useClientTaskResource<ClientTaskWorkbench>>;
  canCreateMemberTasks: boolean;
  createMemberTask: (input: ClientTaskConfigurationInput) => Promise<boolean>;
};
const MemberTaskContext = createContext<MemberTaskContextValue | null>(null);
export function useOptionalMemberTasks() { return useContext(MemberTaskContext); }
export function usePresentedProjectTasks(tasks: ProjectTask[]) {
  const context = useOptionalMemberTasks();
  const members = context?.resource.data?.tasks;
  return useMemo(() => {
    const memberTasks = new Map(members?.map((task) => [task.id, task]));
    return tasks.map((task) => {
      const memberTask = task.kind === "client" ? memberTasks.get(task.id) : null;
      return memberTask ? { ...task, title: memberTask.clientTitle, description: memberTask.clientInstructions, assigneeLabel: memberTask.responsibleLabel, assigneeProfileId: memberTask.responsibleProfileId, clientPublication: memberTask.publication, clientWorkflow: memberTask.workflow } : task;
    });
  }, [tasks, members]);
}
export function MemberTaskLoadStatus() {
  const context = useOptionalMemberTasks();
  if (!context || (context.resource.state === "ready" && !context.resource.message)) return null;
  return <div className="space-y-1" aria-label={copy.staffTitle}><p className="text-label font-semibold text-muted-foreground">{copy.staffTitle}</p>{context.resource.message ? <p role="alert" className="text-body text-muted-foreground">{context.resource.message}</p> : null}<ClientTaskResourceMessage state={context.resource.state} refresh={context.resource.refresh} /></div>;
}

export function ProjectClientTasksProvider({ projectId, capabilities, canDeleteTasks = false, children }: { projectId: string; capabilities: Capabilities; canDeleteTasks?: boolean; children: ReactNode }) {
  const client = useProjectsUiClient();
  const router = useRouter();
  const { milestones } = useProjectDetailData();
  const url = `/api/projects/${encodeURIComponent(projectId)}/client-tasks`;
  const resource = useClientTaskResource<ClientTaskWorkbench>(url, client.requestRaw, { retainDataOnRefresh: true });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<StaffClientTask | null>(null);
  const task = resource.data?.tasks.find((item) => item.id === selectedId) ?? null;
  const allowed = {
    canCreateTasks: capabilities.canCreateTasks && resource.data?.capabilities.canCreateTasks,
    canShareClientTasks: capabilities.canShareClientTasks && resource.data?.capabilities.canShareClientTasks,
    canReviewClientTasks: capabilities.canReviewClientTasks && resource.data?.capabilities.canReviewClientTasks,
  };
  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId: string; taskId: string }>).detail;
      if (detail?.projectId !== projectId) return;
      setSelectedId(detail.taskId); setEditing(false);
      void resource.refresh();
    };
    window.addEventListener(OPEN_CLIENT_TASK_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CLIENT_TASK_EVENT, onOpen);
  }, [projectId, resource.refresh]);
  const mutate: Mutate = async (current, action, input) => {
    const succeeded = await resource.mutate(current ? `${url}/${encodeURIComponent(current.id)}` : url, current ? "PATCH" : "POST", { expectedRevision: current?.revision ?? null, action, input });
    if (succeeded) { setEditing(false); if (action === "delete") { setSelectedId(null); setDeleteTarget(null); } router.refresh(); }
    return succeeded;
  };
  const close = () => { setSelectedId(null); setEditing(false); setDeleteTarget(null); };
  return <MemberTaskContext.Provider value={{ resource, canCreateMemberTasks: Boolean(allowed.canCreateTasks), createMemberTask: (input) => allowed.canCreateTasks ? mutate(null, "create", input) : Promise.resolve(false) }}>
    {children}
    <Sheet open={Boolean(resource.data && task)} onOpenChange={(open) => { if (!open && !resource.busy) close(); }}>
      <SheetContent className={sheetShellClassName}>
        <AppSheetHeader icon={ListChecks} editing={editing} eyebrow={copy.taskEyebrow} title={editing ? copy.editTask : task?.clientTitle || copy.taskEyebrow} description={editing ? copy.editDescription : copy.sheetDescription} />
        {task && editing ? <>
          {resource.message ? <p role="alert" className="px-5 pt-3 text-body">{resource.message}</p> : null}
          <ClientTaskConfiguration key={`${task.id}:${task.revision}`} task={task} organizations={resource.data?.organizations ?? []} milestones={milestones} busy={resource.busy} save={async (input) => { await mutate(task, "configure", input); }} cancel={() => setEditing(false)} remove={canDeleteTasks ? () => setDeleteTarget(task) : undefined} />
        </> : task ? <MemberTaskView key={`${task.id}:${task.revision}`} task={task} organizations={resource.data?.organizations ?? []} busy={resource.busy} canShare={Boolean(allowed.canShareClientTasks)} canReview={Boolean(allowed.canReviewClientTasks)} edit={() => setEditing(true)} mutate={mutate} message={resource.message} /> : null}
      </SheetContent>
    </Sheet>
    <AlertDialog open={Boolean(deleteTarget && task && canDeleteTasks)} onOpenChange={(open) => { if (!open && !resource.busy) setDeleteTarget(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{copy.deleteTask}</AlertDialogTitle><AlertDialogDescription>{copy.deleteDescription(deleteTarget?.clientTitle ?? "")}</AlertDialogDescription></AlertDialogHeader>
        {resource.message ? <p role="alert" className="text-body">{resource.message}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={resource.busy}>{copy.cancel}</AlertDialogCancel>
          <AlertDialogAction disabled={resource.busy || !canDeleteTasks} onClick={(event) => { event.preventDefault(); if (deleteTarget && task?.id === deleteTarget.id && canDeleteTasks) void mutate(deleteTarget, "delete", {}); }}>{resource.busy ? copy.deleting : copy.confirmDelete}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </MemberTaskContext.Provider>;
}
