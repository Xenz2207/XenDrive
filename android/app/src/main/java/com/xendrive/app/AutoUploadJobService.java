package com.xendrive.app;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;

public class AutoUploadJobService extends JobService {
    private static final int JOB_ID = 202601;

    public static void schedule(Context ctx) {
        JobScheduler scheduler = (JobScheduler) ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (scheduler == null) return;
        Prefs prefs = new Prefs(ctx);
        if (!prefs.isAutoSyncEnabled()) {
            scheduler.cancel(JOB_ID);
            return;
        }
        ComponentName cn = new ComponentName(ctx, AutoUploadJobService.class);
        JobInfo job = new JobInfo.Builder(JOB_ID, cn)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_UNMETERED)
                .setPeriodic(15 * 60 * 1000L)
                .setPersisted(true)
                .build();
        scheduler.schedule(job);
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        new Thread(() -> {
            MediaSyncEngine.syncNow(getApplicationContext(), true);
            jobFinished(params, false);
        }).start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true;
    }
}
