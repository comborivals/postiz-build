// Combo Rival addition (comborivals/postiz-build): edit the text of a
// scheduled post over MCP, the content counterpart of upstream's
// postSettingsTool and postAttachmentsTool (same service path, in place).
import { AgentToolInterface } from '@gitroom/nestjs-libraries/chat/agent.tool.interface';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { Injectable } from '@nestjs/common';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { checkAuth } from '@gitroom/nestjs-libraries/chat/auth.context';
import { checkContent } from '@gitroom/nestjs-libraries/posts/post.content.update';

@Injectable()
export class PostContentTool implements AgentToolInterface {
  constructor(private _postsService: PostsService) {}
  name = 'postContentTool';

  run() {
    return createTool({
      id: 'postContentTool',
      mcp: {
        annotations: {
          title: 'Update Post Content',
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      description: `
Replace the text (content) of an existing post (scheduled or draft) that was NOT published yet.
Only the content of the main post changes - its media, settings, comments and publish date stay exactly as they are, and the post keeps its id.
Find the post first (list your posts) and pass its "id" here. A post created for several channels has a separate id on each channel: update each one.
The content is HTML in the same format as when scheduling: each line wrapped in <p>, allowed tags h1, h2, h3, u, strong, li, ul, p.
The new content goes through the same validation as a new post (for example the channel's character limit).
If validation fails, the result contains output.errors describing what to fix; the call can be retried with corrected parameters.
`,
      inputSchema: z.object({
        id: z.string().describe('The "id" of the post whose text to replace'),
        content: z
          .string()
          .describe(
            'The full new content of the main post, HTML, each line wrapped in <p>'
          ),
      }),
      outputSchema: z.object({
        output: z
          .object({
            postId: z.string(),
            publishDate: z.string(),
          })
          .or(z.object({ errors: z.string() })),
      }),
      execute: async (inputData, context) => {
        checkAuth(inputData, context);
        const organizationId = JSON.parse(
          (context?.requestContext as any)?.get('organization') as string
        ).id;

        try {
          const output = await this._postsService.updatePostContent(
            organizationId,
            inputData.id,
            checkContent(inputData.content),
            'MCP'
          );

          return { output };
        } catch (err: any) {
          return {
            output: {
              errors: err?.message || 'Failed to update the post content',
            },
          };
        }
      },
    });
  }
}
