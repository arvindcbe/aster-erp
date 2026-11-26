CREATE TABLE job_tracking(token TEXT PRIMARY KEY,owner TEXT NOT NULL,job_id TEXT NOT NULL,status TEXT NOT NULL,pieces INTEGER NOT NULL,updated TEXT NOT NULL,UNIQUE(owner,job_id));
