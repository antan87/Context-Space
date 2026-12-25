/**
 * @module http/workflow-template-routes
 * The templates for how a team works together.
 */

import type { Hono } from 'hono';
import { execa } from 'execa';

import { detectAIAssistants } from '../harnesses/detect-ai.js';
import { withCleanPathEnv } from '../harnesses/cliAvailability.js';
import { getWorkflowTemplates, saveWorkflowTemplate, deleteWorkflowTemplate } from '../utils/workflows.js';
import { errorResponse } from './request.js';

/** Mounted behind the server's guards. */
export function registerWorkflowTemplateRoutes(app: Hono): void {
  // Get available workflow templates
  app.get('/api/workflows/templates', async (c) => {
    try {
      const templates = await getWorkflowTemplates();
      return c.json({ templates });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Save or update custom teamwork template
  app.post('/api/workflows/templates', async (c) => {
    try {
      const { id, name, content } = await c.req.json<{ id?: string; name?: string; content?: string }>();
      if (!name || !content) {
        return c.json({ error: 'Name and content are required.' }, 400);
      }
      const template = await saveWorkflowTemplate(name, content, id);
      return c.json({ success: true, template });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Delete custom teamwork template
  app.delete('/api/workflows/templates/:id', async (c) => {
    try {
      const id = c.req.param('id');
      const templates = await getWorkflowTemplates();
      const target = templates.find(t => t.id === id);
      if (!target) {
        return c.json({ error: 'Template not found.' }, 404);
      }
      if (!target.custom) {
        return c.json({ error: 'Cannot delete built-in templates.' }, 403);
      }
      await deleteWorkflowTemplate(id);
      return c.json({ success: true });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Analyze teamwork template rules via selected AI coding assistant harness
  app.post('/api/workflows/templates/:id/analyze', async (c) => {
    try {
      const { content, assistant, comment } = await c.req.json<{ content?: string; assistant?: string; comment?: string }>();
      if (!content) {
        return c.json({ error: 'Content is required.' }, 400);
      }

      const selectedAssistant = assistant || 'antigravity';
      let args: string[] = [];
      let commandInput = '';

      let prompt = `You are an expert AI system engineering reviewer. Analyze the following Agent Teamwork Strategy guidelines.
Evaluate its instructions, identify any ambiguities or contradictions, rate its expected effectiveness for orchestrating subagents, and provide specific recommendations or improvements. Format your analysis in clean Markdown with clear headings (e.g. Overview, Strengths, Weaknesses, Recommendations).

After your analysis, provide a fully rewritten, optimized, and complete version of the strategy guidelines incorporating all your recommendations. This rewritten version must be suitable for production orchestration.
You MUST prefix the rewritten version with the exact delimiter line:
=== SUGGESTED IMPROVEMENT START ===
and suffix it with:
=== SUGGESTED IMPROVEMENT END ===`;

      if (comment && comment.trim()) {
        prompt += `\n\nIMPORTANT: The user has provided the following specific instruction/comment that you MUST consider and prioritize during your evaluation and when rewriting the guidelines:\n"${comment.trim()}"`;
      }

      prompt += `\n\n--- GUIDELINES START ---\n${content}\n--- GUIDELINES END ---`;

      const assistants = await detectAIAssistants();
      const target = assistants.find(ai => ai.name === selectedAssistant);
      
      if (!target || !target.detected || !target.command) {
        return c.json({
          error: `AI assistant harness '${selectedAssistant}' is not detected or does not support command-line execution.`
        }, 400);
      }

      if (target.name === 'claude') {
        args = ['-p', prompt];
      } else if (target.name === 'codex') {
        // Captured stdio cannot host the interactive TUI. `codex exec` is the
        // supported non-interactive surface and reuses the user's CLI login.
        args = ['exec', '--color', 'never', '-'];
        commandInput = prompt;
      } else {
        args = [prompt];
      }

      const result = await execa(target.command, [...(target.launch?.args ?? []), ...args], {
        input: commandInput,
        shell: false,
        reject: false,
        ...(target.launch && { env: withCleanPathEnv(process.env, target.launch.path), extendEnv: false }),
      });

      if (result.exitCode !== 0) {
        return c.json({
          error: `AI Assistant harness execution failed (exit code ${result.exitCode}): ${result.stderr || result.stdout || 'Unknown error'}`
        }, 500);
      }

      // Clean potential warning lines or stdout prefixes if present
      let cleanText = result.stdout;
      if (cleanText.includes('Warning: no stdin data received')) {
        cleanText = cleanText.replace(/Warning: no stdin data received in \d+s, proceeding without it\. If piping from a slow command, redirect stdin explicitly: < \/dev\/null to skip, or wait longer\.\r?\n?/, '');
      }

      let analysis = cleanText.trim();
      let suggestedImprovement = '';

      const startDelimiter = '=== SUGGESTED IMPROVEMENT START ===';
      const endDelimiter = '=== SUGGESTED IMPROVEMENT END ===';

      const startIdx = cleanText.indexOf(startDelimiter);
      const endIdx = cleanText.indexOf(endDelimiter);

      if (startIdx !== -1 && endIdx !== -1) {
        analysis = cleanText.substring(0, startIdx).trim();
        suggestedImprovement = cleanText.substring(startIdx + startDelimiter.length, endIdx).trim();
      }

      return c.json({ analysis, suggestedImprovement });
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
