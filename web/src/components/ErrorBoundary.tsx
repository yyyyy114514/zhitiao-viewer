import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode; label?: string }, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error?.message || '页面渲染出现异常' };
  }

  componentDidCatch(error: Error) {
    console.error('[ErrorBoundary]', this.props.label || 'app', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="p-6 flex items-center justify-center min-h-[240px]">
          <div className="bg-white rounded-2xl border border-[#EBE8E0] p-6 max-w-md text-center space-y-3 shadow-xs">
            <AlertTriangle className="w-8 h-8 text-[#C3241E] mx-auto" />
            <p className="font-serif-zt font-bold text-base text-[#1F1E1B]">内容模块渲染异常</p>
            <p className="text-xs text-[#76736B] break-words">{this.state.message}</p>
            <button
              onClick={() => this.setState({ hasError: false, message: '' })}
              className="px-4 py-2 rounded-xl bg-[#C3241E] text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" /> 重试渲染
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
