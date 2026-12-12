import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  sectionLabel?: string;
  compact?: boolean;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: String(error?.message || 'अज्ञात प्राविधिक त्रुटि').slice(0, 220),
    };
  }

  componentDidCatch(error: Error): void {
    // Keep failure contained inside this boundary rather than crashing the whole app
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error(`[ErrorBoundary:${this.props.sectionLabel || 'App'}]`, error);
    }
  }

  handleRetry = () => {
    this.setState({ hasError: false, message: '' });
    this.props.onReset?.();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        className={`flex flex-col items-center justify-center text-center rounded-xl border border-amber-200 bg-amber-50/90 text-slate-800 ${
          this.props.compact ? 'p-4 my-2 gap-2' : 'p-8 my-6 mx-auto max-w-lg gap-3 shadow-sm'
        }`}
      >
        <AlertTriangle className="w-7 h-7 text-amber-600 shrink-0" />
        <h3 className="text-sm sm:text-base font-bold text-slate-900">
          {this.props.sectionLabel
            ? `${this.props.sectionLabel} लोड गर्दा समस्या आयो`
            : 'यो भाग लोड गर्दा प्राविधिक समस्या आयो'}
        </h3>
        <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
          बाँकी पोर्टल सुरक्षित छ। कृपया तलको बटन थिचेर पुनः प्रयास गर्नुहोस्।
        </p>
        <button
          type="button"
          onClick={this.handleRetry}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs sm:text-sm font-semibold hover:bg-slate-800 transition-colors cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          पुनः प्रयास गर्नुहोस्
        </button>
      </div>
    );
  }
}
