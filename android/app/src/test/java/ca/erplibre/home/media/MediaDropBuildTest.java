package ca.erplibre.home.media;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * Source checks of the -PnoMediaDrop switch: build.gradle swaps the drop
 * page's source set, and only src/mediadrop names a listening socket or a
 * TLS context. The unit tests compile the mediadrop set, so the stub is
 * checked by its text.
 */
public class MediaDropBuildTest {

    private static final String STUB = "src/nomediadrop/java/ca/erplibre/home/media/DropServers.java";
    private static final String REAL = "src/mediadrop/java/ca/erplibre/home/media/DropServers.java";

    private static String read(String path) throws IOException {
        return new String(Files.readAllBytes(Paths.get(path)), StandardCharsets.UTF_8);
    }

    private static List<Path> javaFiles(String dir) throws IOException {
        try (Stream<Path> walk = Files.walk(Paths.get(dir))) {
            return walk.filter(p -> p.toString().endsWith(".java")).collect(Collectors.toList());
        }
    }

    @Test
    public void no_media_drop_flag_swaps_the_source_set() throws IOException {
        String gradle = read("build.gradle");
        assertTrue(gradle.contains("def mediaDrop = !project.hasProperty('noMediaDrop')"));
        assertTrue(gradle.contains("buildConfigField \"boolean\", \"MEDIA_DROP\", \"${mediaDrop}\""));
        assertTrue(gradle.contains(
                "addStaticSourceDirectory(mediaDrop ? 'src/mediadrop/java' : 'src/nomediadrop/java')"));
    }

    @Test
    public void only_the_mediadrop_source_set_opens_a_socket() throws IOException {
        List<Path> scanned = new ArrayList<>(javaFiles("src/main/java/ca/erplibre/home/media"));
        scanned.addAll(javaFiles("src/nomediadrop/java"));
        assertTrue(scanned.size() > 1);
        for (Path p : scanned) {
            String src = read(p.toString());
            assertFalse(p.toString(), src.contains("ServerSocket"));
            assertFalse(p.toString(), src.contains("SSLServerSocket"));
            assertFalse(p.toString(), src.contains("SSLContext"));
        }
        String stub = read(STUB);
        assertTrue(stub.contains("static final boolean AVAILABLE = false;"));
        assertTrue(stub.contains("static DropHost open(Config c, DropSink s, DropEvents e)"));
        assertTrue(stub.contains("return null;"));
        String real = read(REAL);
        assertTrue(real.contains("static final boolean AVAILABLE = true;"));
        assertTrue(real.contains("static DropHost open(Config c, DropSink s, DropEvents e)"));
    }
}
