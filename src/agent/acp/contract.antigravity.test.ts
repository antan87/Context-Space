import { vi } from 'vitest';
import { testAcpContract } from '../../test-support/acp-contract.js';

vi.mock('../antigravity-mcp.js', () => ({ checkAntigravityReviewRegistrations: vi.fn() }));

testAcpContract('antigravity');
