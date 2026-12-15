"use client";

import type { ProjectDashboardData } from "../types";
import { ProjectsUiProvider } from "./context";
import { defaultProjectsUiDictionary } from "./dictionary";
import { ProjectBoardKanban } from "./project-board-kanban";
import { ProjectDetailCreateSheetsMount } from "./project-detail-create-sheets/project-detail-create-sheets-mount";
import { ProjectDetailDataProvider } from "./project-detail-data-provider";
import { ProjectEditSheetLazy } from "./project-lazy-panels";
import type { ProjectsNavigationConfig, ProjectsUiClient, ProjectsUiDictionary } from "./types";
import { ProjectClientTasksProvider } from "./client-tasks/staff-client-tasks";
import { PROJECTS_EVENTS, dispatchProjectsEvent } from "./events";
import { Button } from "@brightweblabs/ui";

export type ProjectTasksPermissions = { canEditProjectItems: boolean; canCreateTasks?: boolean; canShareClientTasks?: boolean; canReviewClientTasks?: boolean; canUpdateAssignedTasks: boolean; canCreateProjectLinks: boolean; canManageClientContent: boolean; canOpenEditProject: boolean };

export type ProjectTasksPageProps = {
  client?: ProjectsUiClient;
  initialData: ProjectDashboardData;
  permissions?: Partial<ProjectTasksPermissions>;
  projectRole?: "admin" | "owner" | "contributor" | "observer";
  viewerProfileId?: string;
  dictionary?: ProjectsUiDictionary;
  navigation?: Partial<ProjectsNavigationConfig>;
};

const DEFAULT_PERMISSIONS: ProjectTasksPermissions = { canEditProjectItems: false, canUpdateAssignedTasks: false, canCreateProjectLinks: false, canManageClientContent: false, canOpenEditProject: false };

export function ProjectTasksPage({ client, initialData, permissions, projectRole = "observer", viewerProfileId, dictionary = defaultProjectsUiDictionary, navigation }: ProjectTasksPageProps) {
  const access = { ...DEFAULT_PERMISSIONS, ...permissions };
  const canCreateTasks = access.canCreateTasks ?? access.canEditProjectItems;
  return (
    <ProjectsUiProvider client={client} dictionary={dictionary} navigation={navigation}>
      <ProjectDetailDataProvider initialData={initialData}>
        <ProjectClientTasksProvider canDeleteTasks={access.canEditProjectItems} key={initialData.project.id} projectId={initialData.project.id} capabilities={{ canCreateTasks, canShareClientTasks: access.canShareClientTasks ?? access.canEditProjectItems, canReviewClientTasks: access.canReviewClientTasks ?? access.canEditProjectItems }}>
        <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-6">
          {canCreateTasks ? <div><Button type="button" variant="outline" onClick={() => dispatchProjectsEvent(PROJECTS_EVENTS.openNewTask)}>{dictionary.forms.newTask}</Button></div> : null}
          <ProjectBoardKanban canManageItems={access.canEditProjectItems} canUpdateAssignedTasks={access.canUpdateAssignedTasks} viewerProfileId={viewerProfileId} />
          {access.canOpenEditProject ? <ProjectEditSheetLazy projectId={initialData.project.id} projectRole={projectRole} /> : null}
          <ProjectDetailCreateSheetsMount projectId={initialData.project.id} canCreateMilestonesAndTasks={access.canEditProjectItems} canCreateTasks={canCreateTasks} canCreateLinks={access.canCreateProjectLinks} canManageClientContent={access.canManageClientContent} />
        </div>
        </ProjectClientTasksProvider>
      </ProjectDetailDataProvider>
    </ProjectsUiProvider>
  );
}

export const ProjectBoardPage = ProjectTasksPage;
export default ProjectTasksPage;
