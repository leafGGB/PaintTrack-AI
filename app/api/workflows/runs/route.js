import { createWorkflowRunHandler } from '../../../../lib/server/workflowRunsHttp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = createWorkflowRunHandler();
