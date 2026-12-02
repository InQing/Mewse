import { Component, type ErrorInfo, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';

interface ErrorBoundaryProps {
  /** 崩溃区域的可读名称，用于错误提示文案。 */
  scope: string;
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * 渲染异常兜底：捕获子树内的渲染错误，避免整窗白屏。
 *
 * React 在开发环境会打印完整堆栈到控制台；此处负责把可读信息呈现给用户并提供恢复入口。
 * 恢复方式为「重建子树」：递增 `resetKey` 强制卸载已崩溃的组件树，不影响其余界面。
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[mewse] ${this.props.scope}渲染失败`, error, info.componentStack);
  }

  private reset = () => this.setState({ error: null });

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="flex h-dvh items-center justify-center bg-[var(--bg)] px-6">
        <div className="w-full max-w-[560px] rounded-xl border border-[var(--line)] bg-[var(--card)] p-7">
          <h2 className="mb-3 font-serif text-[19px] text-[var(--ink)]">
            {this.props.scope}渲染出错
          </h2>
          <p className="mb-5 break-words font-mono text-[12px] leading-relaxed text-[var(--muted)]">
            {error.message || String(error)}
          </p>
          <Button variant="primary" onClick={this.reset}>
            重新尝试
          </Button>
        </div>
      </div>
    );
  }
}
