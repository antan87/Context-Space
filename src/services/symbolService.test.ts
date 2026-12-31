import { afterEach, describe, it, expect, vi } from 'vitest';
import { Parser, Tree } from 'web-tree-sitter';
import { extractAstSymbols, MonacoSymbolKind } from './symbolService.js';

describe('symbolService AST Extraction', () => {
  it('extracts symbols from CancelOrderController.cs with constructor and multiline method', async () => {
    const content = `
namespace Example.OrderService.Api.Controllers.Orders.CancelOrder;

[ApiController]
public sealed class CancelOrderController : ControllerBase
{
    private readonly IOrderService _orders;

    public CancelOrderController(IOrderService orders)
    {
        _orders = orders;
    }

    [HttpPost("{orderId}/cancel")]
    public async Task<ActionResult<CreateOrderResponse>> Cancel(
        [FromRoute] string? orderId,
        [FromBody] CancelOrderRequest request,
        CancellationToken cancellationToken = default)
    {
        return Ok();
    }
}
`;

    const symbols = await extractAstSymbols('CancelOrderController.cs', content);
    expect(symbols.length).toBeGreaterThanOrEqual(3);

    const classSym = symbols.find((s) => s.name === 'CancelOrderController' && s.kindLabel === 'class');
    expect(classSym).toBeDefined();
    expect(classSym?.kind).toBe(MonacoSymbolKind.Class);

    const ctorSym = symbols.find((s) => s.name === 'CancelOrderController' && s.kindLabel === 'constructor');
    expect(ctorSym).toBeDefined();
    expect(ctorSym?.kind).toBe(MonacoSymbolKind.Constructor);
    expect(ctorSym?.containerName).toBe('CancelOrderController');

    const methodSym = symbols.find((s) => s.name === 'Cancel' && s.kindLabel === 'method');
    expect(methodSym).toBeDefined();
    expect(methodSym?.kind).toBe(MonacoSymbolKind.Method);
    expect(methodSym?.containerName).toBe('CancelOrderController');
  });

  it('extracts symbols from OrderEndpointsTests.cs', async () => {
    const content = `
namespace Example.OrderService.ApiTests.Controllers;

public sealed class OrderEndpointsTests : IDisposable
{
    public OrderEndpointsTests()
    {
    }

    [Fact]
    public async Task CancelOrder_ValidRequest_ReturnsOk()
    {
    }

    public void Dispose()
    {
    }
}
`;

    const symbols = await extractAstSymbols('OrderEndpointsTests.cs', content);
    expect(symbols.length).toBeGreaterThanOrEqual(3);

    const classSym = symbols.find((s) => s.name === 'OrderEndpointsTests' && s.kindLabel === 'class');
    expect(classSym).toBeDefined();

    const ctorSym = symbols.find((s) => s.name === 'OrderEndpointsTests' && s.kindLabel === 'constructor');
    expect(ctorSym).toBeDefined();
    expect(ctorSym?.kind).toBe(MonacoSymbolKind.Constructor);

    const disposeMethod = symbols.find((s) => s.name === 'Dispose' && s.kindLabel === 'method');
    expect(disposeMethod).toBeDefined();
  });

  it('extracts TypeScript classes, constructors, methods, and functions', async () => {
    const tsCode = `
export interface WorkerConfig {
  id: string;
}

export class TaskRunner {
  private config: WorkerConfig;

  constructor(config: WorkerConfig) {
    this.config = config;
  }

  public async execute(taskId: string): Promise<void> {
    console.log(taskId);
  }
}

export function helperFunction(): boolean {
  return true;
}

export const arrowRunner = async (x: number) => x * 2;
`;
    const symbols = await extractAstSymbols('runner.ts', tsCode);
    const names = symbols.map((s) => `${s.name}:${s.kindLabel}`);
    expect(names).toContain('WorkerConfig:interface');
    expect(names).toContain('id:property');
    expect(names).toContain('TaskRunner:class');
    expect(names).toContain('config:property');
    expect(names).toContain('constructor:constructor');
    expect(names).toContain('execute:method');
    expect(names).toContain('helperFunction:function');
    expect(names).toContain('arrowRunner:function');
  });

  it('extracts Python classes, constructors (__init__), and methods', async () => {
    const pyCode = `
class DataPipeline:
    def __init__(self, name: str):
        self.name = name

    def process(self, batch: list):
        pass

def standalone_task():
    pass
`;
    const symbols = await extractAstSymbols('pipeline.py', pyCode);
    const names = symbols.map((s) => `${s.name}:${s.kindLabel}`);
    expect(names).toContain('DataPipeline:class');
    expect(names).toContain('__init__:constructor');
    expect(names).toContain('process:method');
    expect(names).toContain('standalone_task:function');
  });

  it('extracts Go types, methods, and functions', async () => {
    const goCode = `
package service

type ServiceInterface interface {
    Run() error
}

type Server struct {
    port int
}

func (s *Server) Start() error {
    return nil
}

func NewServer(port int) *Server {
    return &Server{port: port}
}
`;
    const symbols = await extractAstSymbols('server.go', goCode);
    const names = symbols.map((s) => `${s.name}:${s.kindLabel}`);
    expect(names).toContain('ServiceInterface:interface');
    expect(names).toContain('Server:class');
    expect(names).toContain('port:property');
    expect(names).toContain('Start:method');
    expect(names).toContain('NewServer:function');
  });

  it('extracts C# 12 primary constructors on classes and records', async () => {
    const csCode = `
namespace Demo;
public class GreeterService(ILogger logger, string greeting)
{
    public void Greet() {}
}
`;
    const symbols = await extractAstSymbols('GreeterService.cs', csCode);
    const ctorSym = symbols.find((s) => s.name === 'GreeterService' && s.kindLabel === 'constructor');
    expect(ctorSym).toBeDefined();
    expect(ctorSym?.kind).toBe(MonacoSymbolKind.Constructor);
    expect(ctorSym?.containerName).toBe('GreeterService');
  });

  it('extracts Rust structs, enums, traits, struct fields, and impl methods', async () => {
    const rustCode = `
pub trait Repository {
    fn find_by_id(&self, id: &str) -> Option<String>;
}

pub struct SqlRepository {
    pub connection_str: String,
}

impl SqlRepository {
    pub fn new(conn: &str) -> Self {
        SqlRepository { connection_str: conn.to_string() }
    }
}

pub fn global_helper() {}
`;
    const symbols = await extractAstSymbols('repo.rs', rustCode);
    const names = symbols.map((s) => `${s.name}:${s.kindLabel}`);
    expect(names).toContain('Repository:interface');
    expect(names).toContain('SqlRepository:class');
    expect(names).toContain('connection_str:property');
    expect(names).toContain('new:method');
    expect(names).toContain('global_helper:function');
  });

  it('returns empty array for unsupported or empty files', async () => {
    expect(await extractAstSymbols('style.css', 'body { color: red; }')).toEqual([]);
    expect(await extractAstSymbols('empty.cs', '   ')).toEqual([]);
  });
});

describe('symbolService WASM resource release', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('deletes the parser and the tree after a successful extraction', async () => {
    const deleteParser = vi.spyOn(Parser.prototype, 'delete');
    const deleteTree = vi.spyOn(Tree.prototype, 'delete');

    const symbols = await extractAstSymbols('sample.ts', 'export class Sample { run() { return 1; } }');

    expect(symbols.map((s) => s.name)).toContain('Sample');
    expect(deleteParser).toHaveBeenCalledTimes(1);
    expect(deleteTree).toHaveBeenCalledTimes(1);
  });

  it('still deletes both when walking the tree throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(Tree.prototype, 'rootNode', 'get').mockImplementation(() => {
      throw new Error('walk failed');
    });
    const deleteParser = vi.spyOn(Parser.prototype, 'delete');
    const deleteTree = vi.spyOn(Tree.prototype, 'delete');

    await expect(extractAstSymbols('sample.ts', 'export const a = 1;')).resolves.toEqual([]);

    expect(deleteParser).toHaveBeenCalledTimes(1);
    expect(deleteTree).toHaveBeenCalledTimes(1);
  });

  it('deletes the parser when parsing yields no tree', async () => {
    vi.spyOn(Parser.prototype, 'parse').mockReturnValue(null);
    const deleteParser = vi.spyOn(Parser.prototype, 'delete');
    const deleteTree = vi.spyOn(Tree.prototype, 'delete');

    await expect(extractAstSymbols('sample.ts', 'export const a = 1;')).resolves.toEqual([]);

    expect(deleteParser).toHaveBeenCalledTimes(1);
    expect(deleteTree).not.toHaveBeenCalled();
  });
});
