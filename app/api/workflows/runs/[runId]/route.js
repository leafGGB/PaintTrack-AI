import { createWorkflowRunDetailHandler } from '../../../../../lib/server/workflowRunDetailHttp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = createWorkflowRunDetailHandler();
