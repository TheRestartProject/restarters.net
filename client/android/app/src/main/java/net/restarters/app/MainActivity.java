package net.restarters.app;

import android.os.Bundle;
import android.os.Environment;
import com.getcapacitor.BridgeActivity;
import java.io.File;

public class MainActivity extends BridgeActivity {
    private static final long ONE_DAY_MS = 24L * 60 * 60 * 1000;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        deleteOldCameraPictures();
    }

    // Photos taken through the WebView file chooser stay here at full size.
    // The page has read them long before a day has passed. Housekeeping only:
    // it must never stop the app from starting.
    private void deleteOldCameraPictures() {
        new Thread(() -> {
            try {
                File dir = getExternalFilesDir(Environment.DIRECTORY_PICTURES);
                File[] files = dir == null ? null : dir.listFiles();
                if (files == null) {
                    return;
                }
                long cutoff = System.currentTimeMillis() - ONE_DAY_MS;
                for (File file : files) {
                    try {
                        if (file.isFile() && file.lastModified() < cutoff) {
                            file.delete();
                        }
                    } catch (Throwable ignored) {
                        // Leave this file; try the next.
                    }
                }
            } catch (Throwable ignored) {
                // Nothing to clean up is not worth a crash.
            }
        }, "camera-picture-cleanup").start();
    }
}
