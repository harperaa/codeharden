// Types of `trial-files.mjs` for the trial's TypeScript modules (type-checked with the server).

export declare const TRIAL_REMOTE: string;

export interface TrialPaths {
  root: string;
  home: string;
  user: string;
  projects: string;
  project: string;
  bare: string;
  gitconfig: string;
  bin: string;
  shims: string;
  shell: string;
  control: string;
}

export declare function trialRoot(repo: string, env?: NodeJS.ProcessEnv): string;
export declare function trialPaths(root: string): TrialPaths;
export declare function trialEnv(paths: TrialPaths, base?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export declare function prepareTrial(paths: TrialPaths, env: NodeJS.ProcessEnv): string[];
