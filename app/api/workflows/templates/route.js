import { createWorkflowTemplatesHandler } from '../../../../lib/server/workflowTemplatesHttp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = createWorkflowTemplatesHandler();
