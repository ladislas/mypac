import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { parseGitHubTarget, type GitHubTarget } from "./helpers.ts";

export type Run = (command: string, args: string[], timeout?: number) => Promise<string>;

export function runner(pi: ExtensionAPI, cwd: string): Run {
	return async (command, args, timeout = 30_000) => {
		const result = await pi.exec(command, args, { cwd, timeout });
		if (result.code !== 0) {
			const detail = [result.stderr.trim(), result.stdout.trim()].filter(Boolean).join("\n");
			throw new Error(`${command} ${args[0]} failed (exit ${result.code})${detail ? `:\n${detail}` : "."}`);
		}
		return result.stdout;
	};
}

const query = `query($owner:String!, $repo:String!, $number:Int!) {
  repository(owner:$owner, name:$repo) {
    issueOrPullRequest(number:$number) {
      __typename
      ... on Issue {
        number title url
        labels(first:100) { nodes { name } pageInfo { hasNextPage } }
        linkedBranches(first:100) { nodes { ref { name repository { nameWithOwner } } } pageInfo { hasNextPage } }
        closedByPullRequestsReferences(first:100,includeClosedPrs:true) {
          nodes { number state headRefName headRepository { nameWithOwner } } pageInfo { hasNextPage }
        }
      }
      ... on PullRequest { number title url headRefName headRepository { nameWithOwner } }
    }
  }
}`;

type Repo = { nameWithOwner: string } | null;
type Head = { headRefName: string; headRepository: Repo };
type Connection<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean } };
type Resource = { number: number; title: string; url: string } & (
	| { __typename: "PullRequest" } & Head
	| { __typename: "Issue"; labels: Connection<{ name: string }>; linkedBranches: Connection<{ ref: { name: string; repository: Repo } | null }>; closedByPullRequestsReferences: Connection<Head & { number: number; state: string }> }
);

export function sameRepo(repo: Repo | undefined, expected: string): boolean {
	return repo?.nameWithOwner.toLowerCase() === expected.toLowerCase();
}

export async function resolveTarget(run: Run, target: GitHubTarget, explicitPR: boolean) {
	const repo = (await run("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"])).trim();
	if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("Could not infer GitHub repository.");
	if (target.kind === "url" && `${target.owner}/${target.repo}`.toLowerCase() !== repo.toLowerCase()) {
		throw new Error(`Expected ${repo}; provided ${target.owner}/${target.repo}. Cross-repository URLs are not allowed.`);
	}
	const [owner, name] = repo.split("/");
	const raw = await run("gh", ["api", "graphql", "-f", `query=${query}`, "-f", `owner=${owner}`, "-f", `repo=${name}`, "-F", `number=${target.number}`, "--jq", ".data.repository.issueOrPullRequest"]);
	const value = JSON.parse(raw) as Resource | null;
	const kind = value?.__typename === "PullRequest" ? "pull" : value?.__typename === "Issue" ? "issues" : undefined;
	const url = value && typeof value.url === "string" && parseGitHubTarget(value.url);
	if (!value || !kind || !url || url.kind !== "url" || url.resource !== kind || url.number !== target.number || value.number !== target.number || !sameRepo({ nameWithOwner: `${url.owner}/${url.repo}` }, repo) || typeof value.title !== "string") {
		throw new Error(`Could not resolve GitHub target #${target.number} in ${repo}.`);
	}
	if ((explicitPR && kind !== "pull") || (target.kind === "url" && target.resource !== kind)) throw new Error(`#${target.number} is not the requested GitHub resource type.`);
	return { repo, value };
}

function complete<T>(connection: Connection<T>): T[] {
	if (connection.pageInfo.hasNextPage) throw new Error("Too many issue associations to resolve safely; use the explicit PR or branch command.");
	return connection.nodes;
}

export function issueAssociations(issue: Extract<Resource, { __typename: "Issue" }>, repo: string) {
	const branches = complete(issue.linkedBranches).flatMap(({ ref }) => ref ? [ref] : []);
	const prs = complete(issue.closedByPullRequestsReferences);
	const external = prs.find((pr) => pr.state === "OPEN" && !sameRepo(pr.headRepository, repo));
	if (external || branches.some(({ repository }) => !sameRepo(repository, repo))) {
		throw new Error(`Issue has an implementation branch outside ${repo}${external ? ` (PR #${external.number})` : ""}; refusing to create a competing branch.`);
	}
	return {
		branches: [...branches.map(({ name }) => name), ...prs.filter((head) => sameRepo(head.headRepository, repo)).map((head) => head.headRefName)],
		bug: complete(issue.labels).some(({ name }) => name.toLowerCase() === "bug"),
	};
}

function githubRemote(url: string): string {
	return /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::22)?\/|ssh:\/\/git@ssh\.github\.com:443\/)([\w.-]+\/[\w.-]+?)\/?$/i.exec(url)?.[1].replace(/\.git$/i, "").toLowerCase() ?? "";
}

export async function githubRemotes(run: Run, repo: string): Promise<string[]> {
	const names = (await run("git", ["remote"])).trim().split(/\s+/).filter(Boolean);
	const matches = await Promise.all(names.map(async (name) => {
		const urls = (await run("git", ["remote", "get-url", "--all", "--", name])).trim().split("\n");
		return urls.every((url) => githubRemote(url) === repo.toLowerCase()) ? name : undefined;
	}));
	const matching = matches.filter((name) => name !== undefined);
	if (!matching.length) throw new Error(`No Git remote matches ${repo}.`);
	return matching;
}

export async function verifyPushRemote(run: Run, remote: string, repo: string) {
	const urls = (await run("git", ["remote", "get-url", "--push", "--all", "--", remote])).trim().split("\n");
	if (!urls.every((url) => githubRemote(url) === repo.toLowerCase())) throw new Error(`Remote ${remote} has a push URL outside ${repo}; refusing to prepare the PR.`);
}

export function preferredRemote(names: string[]): string {
	if (names.includes("origin")) return "origin";
	if (names.length === 1) return names[0];
	throw new Error(`Cannot choose a remote: ${names.join(", ") || "none configured"}.`);
}

export async function remoteHeads(run: Run, remote: string, branch?: string): Promise<Map<string, string>> {
	const output = await run("git", ["ls-remote", "--heads", "--", remote, ...(branch ? [`refs/heads/${branch}`] : [])]);
	return new Map(output.trim().split("\n").filter(Boolean).map((line) => {
		const match = /^([a-f0-9]{40,64})\trefs\/heads\/(.+)$/.exec(line);
		if (!match) throw new Error(`Invalid branch listing from ${remote}.`);
		return [match[2], match[1]];
	}));
}
