import { registerPlugin } from "@capacitor/core";

/** What the APK knows of its own build (BuildInfoPlugin.java). */
export interface NativeBuildInfo {
    versionName: string;
    versionCode: number;
    /** "debug" or "release". */
    buildType: string;
    debug: boolean;
    /** Full hash of the commit Gradle built from; "" when git could not tell. */
    commit: string;
    /** Branch Gradle built from; "" when detached or unknown. */
    branch: string;
    /** Tracked files differed from the commit; false when commit is "". */
    dirty: boolean;
    /** The Gradle switches of the build, as typed on the command line (« -PlanCleartext »). */
    switches: string[];
}

interface BuildInfoPluginApi {
    get(): Promise<NativeBuildInfo>;
}

export const BuildInfoPlugin = registerPlugin<BuildInfoPluginApi>("BuildInfoPlugin");
