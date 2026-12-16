import { Body, Controller, Get, Headers, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CorrelationId, CurrentUser, Requires, type AuthUser } from '../../common/auth.js';
import { etag, parseIfMatch, type Actor } from '../../common/db-helpers.js';
import { IdempotencyService } from '../../common/idempotency.js';
import { parse } from '../../common/validation.js';
import { NoteBody, PolicyBody, RefundExportQuery, ReturnExportQuery, StaffToolsService } from './staff-tools.service.js';

function staffActor(user: AuthUser, correlationId: string): Actor {
  return { id: user.id, role: user.role, type: 'STAFF', correlationId };
}

function sendCsv(res: Response, name: string, csv: string) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}-${new Date().toISOString().slice(0, 10)}.csv"`);
  return csv;
}

/** Staff reporting and settings. Paths are distinct from /admin/returns/:returnNo on purpose. */
@Controller('admin')
export class StaffToolsController {
  constructor(
    private readonly tools: StaffToolsService,
    private readonly idem: IdempotencyService,
  ) {}

  @Get('dashboard')
  @Requires('returns.read.any')
  dashboard() {
    return this.tools.dashboard();
  }

  @Get('queue-counts')
  @Requires('returns.read.any')
  queueCounts() {
    return this.tools.queueCounts();
  }

  @Get('exports/returns.csv')
  @Requires('returns.read.any')
  async exportReturns(@CurrentUser() u: AuthUser, @Query() query: unknown, @CorrelationId() cid: string, @Res({ passthrough: true }) res: Response) {
    const q = parse(ReturnExportQuery, query);
    return sendCsv(res, 'returns', await this.tools.exportReturns(q, staffActor(u, cid)));
  }

  @Get('exports/refunds.csv')
  @Requires('refunds.read')
  async exportRefunds(@CurrentUser() u: AuthUser, @Query() query: unknown, @CorrelationId() cid: string, @Res({ passthrough: true }) res: Response) {
    const q = parse(RefundExportQuery, query);
    return sendCsv(res, 'refunds', await this.tools.exportRefunds(q, staffActor(u, cid)));
  }

  @Get('returns/:returnNo/notes')
  @Requires('returns.read.any')
  notes(@Param('returnNo') returnNo: string) {
    return this.tools.listNotes(returnNo);
  }

  @Post('returns/:returnNo/notes')
  @Requires('returns.read.any')
  addNote(@CurrentUser() u: AuthUser, @Param('returnNo') returnNo: string, @Body() raw: unknown, @Headers('idempotency-key') key: string | undefined, @CorrelationId() cid: string) {
    const body = parse(NoteBody, raw);
    return this.idem.run({ userId: u.id, route: `return-note:${returnNo}`, key, body }, () => this.tools.addNote(returnNo, body, staffActor(u, cid)));
  }

  @Get('policy')
  @Requires('returns.read.any')
  async policy(@Res({ passthrough: true }) res: Response) {
    const p = await this.tools.policy();
    res.setHeader('ETag', etag(p.version));
    return p;
  }

  @Put('policy')
  @Requires('policy.manage')
  updatePolicy(@CurrentUser() u: AuthUser, @Body() raw: unknown, @Headers('if-match') ifMatch: string | undefined, @CorrelationId() cid: string) {
    return this.tools.updatePolicy(parse(PolicyBody, raw), parseIfMatch(ifMatch, true)!, staffActor(u, cid));
  }
}
