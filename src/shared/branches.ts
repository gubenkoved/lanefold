/** What the Branches view says of branches beside the refs themselves. */

/** Someone who made the latest commit of a branch. */
export interface BranchAuthor {
  readonly name: string;
  readonly email: string;
}

/** Who made the latest commit of every branch, and what it says. */
export interface BranchTips {
  /** Each of them once. */
  readonly authors: readonly BranchAuthor[];
  /** By the commit a branch is at: its author (an index into `authors`) and its subject. */
  readonly commits: Readonly<Record<string, readonly [author: number, subject: string]>>;
  /** The address git makes commits with here, if it has one: whose branches are one's own. */
  readonly self?: string;
}

/** How a branch stands against another: the commits only it has, and those only the other has. */
export type BranchStanding = readonly [own: number, behind: number];

/** How the branches stand against one of them (or any commit). */
export interface BranchStandings {
  /** The commit they are compared with. */
  readonly base: string;
  /** By the commit a branch is at. With `merged`, only what was counted already. */
  readonly counts: Readonly<Record<string, BranchStanding>>;
  /**
   * Git before 2.41 cannot count for all branches at once: then only the commits (of branches)
   * that are in the base's history already, and `branches.count` counts for a few at a time.
   */
  readonly merged?: readonly string[];
}

/** The most branches `branches.count` and `branches.changes` count for in one request. */
export const COUNT_LIMIT = 100;
