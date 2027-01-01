package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.List;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * Source checks of the -PnoMediaOdoo switch: build.gradle swaps the
 * transfer source set and stacks a manifest that removes the service; the
 * stub has the facade's static methods and no network class, and the main
 * source set holds no transfer engine. The unit tests compile the
 * mediaodoo set, so the stub is checked by its text.
 */
public class MediaOdooBuildTest {

    private static final String STUB = "src/nomediaodoo/java/ca/erplibre/home/media/MediaTransfers.java";
    private static final String REAL = "src/mediaodoo/java/ca/erplibre/home/media/MediaTransfers.java";

    private static String read(String path) throws IOException {
        return new String(Files.readAllBytes(Paths.get(path)), StandardCharsets.UTF_8);
    }

    private static TreeSet<String> statics(String src) {
        TreeSet<String> out = new TreeSet<>();
        Matcher m = Pattern.compile("\\n    (?:public )?static [\\w<>.]+ (\\w+)\\(").matcher(src);
        while (m.find()) out.add(m.group(1));
        return out;
    }

    @Test
    public void no_media_odoo_flag_swaps_the_source_set_and_drops_the_service() throws IOException {
        String gradle = read("build.gradle");
        assertTrue(gradle.contains("def mediaOdoo = !project.hasProperty('noMediaOdoo')"));
        assertTrue(gradle.contains("buildConfigField \"boolean\", \"MEDIA_ODOO\", \"${mediaOdoo}\""));
        assertTrue(gradle.contains(
            "addStaticSourceDirectory(mediaOdoo ? 'src/mediaodoo/java' : 'src/nomediaodoo/java')"));
        assertTrue(gradle.contains("addStaticManifestFile('src/nomediaodoo/AndroidManifest.xml')"));
        String manifest = read("src/nomediaodoo/AndroidManifest.xml");
        assertTrue(manifest.contains("tools:node=\"remove\""));
        assertTrue(manifest.contains("android:name=\".media.MediaTransferService\""));
        assertFalse(manifest.contains("uses-permission"));
    }

    @Test
    public void the_stub_has_the_facade_and_nothing_else() throws IOException {
        String stub = read(STUB);
        String real = read(REAL);
        assertTrue(stub.contains("public static final boolean AVAILABLE = false;"));
        assertTrue(real.contains("public static final boolean AVAILABLE = true;"));
        TreeSet<String> realPublic = statics(real);
        realPublic.removeIf(n -> n.equals("runner") || n.equals("emit") || n.equals("setServiceEvents")
            || n.equals("strings") || n.equals("prefs"));
        assertEquals(realPublic, statics(stub));
        assertFalse(stub.contains("okhttp3"));
        assertFalse(stub.contains("MediaTransferService"));
        assertTrue(stub.contains("new UnsupportedOperationException(\"removed\")"));
    }

    @Test
    public void the_main_source_set_has_no_engine() throws IOException {
        List<Path> files;
        try (Stream<Path> walk = Files.walk(Paths.get("src/main/java/ca/erplibre/home/media"))) {
            files = walk.filter(p -> p.toString().endsWith(".java")).collect(Collectors.toList());
        }
        assertTrue(files.size() > 10);
        for (Path p : files) {
            String src = read(p.toString());
            assertFalse(p.toString(), src.contains("OkHttpClient"));
            assertFalse(p.toString(), src.contains("MediaTransferService"));
        }
    }
}
