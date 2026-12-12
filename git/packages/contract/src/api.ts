/**
 * The whole API as one `HttpApi`, and one per group for a server that mounts
 * (or a client that derives) a part of it.
 */
import { HttpApi } from "effect/http-api";
import { withApiDefaults } from "./http/auth";
import { CiGroup, StatusesGroup, TerraformGroup } from "./groups/automation";
import { ContentsGroup } from "./groups/contents";
import { IssueImportsGroup } from "./groups/imports";
import { IssuesGroup, LabelsGroup, MilestonesGroup } from "./groups/issues";
import { HooksGroup } from "./groups/hooks";
import { HostingGroup } from "./groups/hosting";
import { MirrorsGroup } from "./groups/mirrors";
import { GithubAccountGroup, GithubLinkGroup } from "./groups/github";
import { SecretsGroup } from "./groups/secrets";
import { NamespacesGroup } from "./groups/namespaces";
import { BranchesGroup } from "./groups/branches";
import { ChatsGroup } from "./groups/chats";
import { CryptoGroup, CryptoListsGroup } from "./groups/crypto";
import { RepositoriesGroup, RepositoryListsGroup } from "./groups/repositories";
import {
  AgentsGroup,
  DeployStepsGroup,
  FindingsGroup,
  InstructionsGroup,
  ReviewGroup,
  ReviewSettingsGroup,
  T3Group,
  TracesGroup,
  VersionsGroup,
} from "./groups/review";
import { SessionGroup } from "./groups/session";
import { TemporaryGroup } from "./groups/temporary";
import { UsernamesGroup } from "./groups/usernames";
import { WorkspaceGroup } from "./groups/workspace";
import {
  AccountGroup,
  CollaboratorsGroup,
  DeployKeysGroup,
  ProtectedBranchesGroup,
} from "./groups/settings";

/** Every group, in the order the documentation lists them. */
export const GIT_API_GROUPS = [
  SessionGroup,
  NamespacesGroup,
  RepositoryListsGroup,
  RepositoriesGroup,
  ContentsGroup,
  IssuesGroup,
  BranchesGroup,
  VersionsGroup,
  TracesGroup,
  FindingsGroup,
  InstructionsGroup,
  DeployStepsGroup,
  AgentsGroup,
  ReviewSettingsGroup,
  ReviewGroup,
  WorkspaceGroup,
  T3Group,
  LabelsGroup,
  MilestonesGroup,
  CollaboratorsGroup,
  ProtectedBranchesGroup,
  DeployKeysGroup,
  MirrorsGroup,
  HooksGroup,
  GithubLinkGroup,
  SecretsGroup,
  ChatsGroup,
  CryptoGroup,
  CryptoListsGroup,
  IssueImportsGroup,
  AccountGroup,
  GithubAccountGroup,
  StatusesGroup,
  CiGroup,
  TerraformGroup,
  UsernamesGroup,
  HostingGroup,
  TemporaryGroup,
] as const;

/** `git.infrawrench.com/api`: every group. */
export class GitApi extends withApiDefaults(
  HttpApi.make("git")
    .add(SessionGroup)
    .add(NamespacesGroup)
    .add(RepositoryListsGroup)
    .add(RepositoriesGroup)
    .add(ContentsGroup)
    .add(IssuesGroup)
    .add(BranchesGroup)
    .add(VersionsGroup)
    .add(TracesGroup)
    .add(FindingsGroup)
    .add(InstructionsGroup)
    .add(DeployStepsGroup)
    .add(AgentsGroup)
    .add(ReviewSettingsGroup)
    .add(ReviewGroup)
    .add(WorkspaceGroup)
    .add(T3Group)
    .add(LabelsGroup)
    .add(MilestonesGroup)
    .add(CollaboratorsGroup)
    .add(ProtectedBranchesGroup)
    .add(DeployKeysGroup)
    .add(MirrorsGroup)
    .add(HooksGroup)
    .add(GithubLinkGroup)
    .add(SecretsGroup)
    .add(ChatsGroup)
    .add(CryptoGroup)
    .add(CryptoListsGroup)
    .add(IssueImportsGroup)
    .add(AccountGroup)
    .add(GithubAccountGroup)
    .add(StatusesGroup)
    .add(CiGroup)
    .add(TerraformGroup)
    .add(UsernamesGroup)
    .add(HostingGroup)
    .add(TemporaryGroup),
) {}

export class SessionApi extends withApiDefaults(HttpApi.make("git-session").add(SessionGroup)) {}
export class NamespacesApi extends withApiDefaults(
  HttpApi.make("git-namespaces").add(NamespacesGroup),
) {}
export class RepositoriesApi extends withApiDefaults(
  HttpApi.make("git-repositories").add(RepositoryListsGroup).add(RepositoriesGroup),
) {}
export class ContentsApi extends withApiDefaults(HttpApi.make("git-contents").add(ContentsGroup)) {}
export class IssuesApi extends withApiDefaults(
  HttpApi.make("git-issues").add(IssuesGroup).add(LabelsGroup).add(MilestonesGroup),
) {}
export class BranchesApi extends withApiDefaults(HttpApi.make("git-branches").add(BranchesGroup)) {}
/** Versions, traces, findings, instructions, deployment steps, agents and what configures them. */
export class ReviewApi extends withApiDefaults(
  HttpApi.make("git-review")
    .add(VersionsGroup)
    .add(TracesGroup)
    .add(FindingsGroup)
    .add(InstructionsGroup)
    .add(DeployStepsGroup)
    .add(AgentsGroup)
    .add(ReviewSettingsGroup)
    .add(ReviewGroup)
    .add(WorkspaceGroup)
    .add(T3Group),
) {}
export class RepositorySettingsApi extends withApiDefaults(
  HttpApi.make("git-repository-settings")
    .add(CollaboratorsGroup)
    .add(ProtectedBranchesGroup)
    .add(DeployKeysGroup)
    .add(MirrorsGroup)
    .add(HooksGroup)
    .add(GithubLinkGroup)
    .add(SecretsGroup)
    .add(IssueImportsGroup),
) {}
export class CryptoApi extends withApiDefaults(
  HttpApi.make("git-crypto").add(CryptoGroup).add(CryptoListsGroup),
) {}
export class ChatsApi extends withApiDefaults(HttpApi.make("git-chats").add(ChatsGroup)) {}
export class AccountApi extends withApiDefaults(
  HttpApi.make("git-account").add(AccountGroup).add(GithubAccountGroup),
) {}
export class StatusesApi extends withApiDefaults(HttpApi.make("git-statuses").add(StatusesGroup)) {}
export class CiApi extends withApiDefaults(HttpApi.make("git-ci").add(CiGroup)) {}
export class TerraformApi extends withApiDefaults(
  HttpApi.make("git-terraform").add(TerraformGroup),
) {}
/** For the site's operators: usernames kept back and given to people. */
export class UsernamesApi extends withApiDefaults(
  HttpApi.make("git-usernames").add(UsernamesGroup),
) {}
export class HostingApi extends withApiDefaults(HttpApi.make("git-hosting").add(HostingGroup)) {}
export class TemporaryApi extends withApiDefaults(
  HttpApi.make("git-temporary").add(TemporaryGroup),
) {}
