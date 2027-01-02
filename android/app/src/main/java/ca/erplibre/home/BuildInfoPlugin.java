package ca.erplibre.home;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * What the APK knows of its own build, for the À propos page: get() resolves
 * versionName, versionCode, buildType ("debug" or "release"), debug, the git
 * commit, branch and dirty state android/app/build.gradle read at build time
 * (commit and branch "" when git could not tell), and switches, the Gradle
 * switches it was built with (BuildInfoMath). Constants only: no permission,
 * no I/O.
 */
@CapacitorPlugin(name = "BuildInfoPlugin")
public class BuildInfoPlugin extends Plugin {

    @PluginMethod
    public void get(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("versionName", BuildConfig.VERSION_NAME);
        ret.put("versionCode", BuildConfig.VERSION_CODE);
        ret.put("buildType", BuildConfig.BUILD_TYPE);
        ret.put("debug", BuildConfig.DEBUG);
        ret.put("commit", BuildConfig.GIT_COMMIT);
        ret.put("branch", BuildConfig.GIT_BRANCH);
        ret.put("dirty", BuildConfig.GIT_DIRTY);
        JSArray switches = new JSArray();
        for (String name : BuildInfoMath.switchesOn(BuildInfoMath.buildSwitches())) switches.put(name);
        ret.put("switches", switches);
        call.resolve(ret);
    }
}
