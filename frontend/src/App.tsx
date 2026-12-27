import React, { useState, useEffect } from 'react';
import Header from './components/Header';
import Footer from './components/Footer';
import FileUpload from './components/FileUpload';
import Button from './components/Button';
import { DownloadJSON } from './components/DownloadJSON';
import styles from './App.module.css';

const App: React.FC = () => {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [intervals, setIntervals] = useState<any[]>([]);
  const [semiAutomaticFix, setSemiAutomaticFix] = useState(false);
  const [suggestFixes, setSuggestFixes] = useState(true);
  const [fixPreview, setFixPreview] = useState<any>(null);
  const [poolLength, setPoolLength] = useState<number | null>(null);
  const [poolLengthUnit, setPoolLengthUnit] = useState<string>('metric');
  const [expandedRows, setExpandedRows] = useState<Set<number>>(new Set());
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('theme');
    return (saved as 'light' | 'dark') || 'light';
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('theme', theme);
  }, [theme]);

  // Recalculate lap distances and pace when pool length changes
  useEffect(() => {
    if (poolLength === null || poolLength <= 0 || intervals.length === 0) return;

    setIntervals(prev => {
      const updated = prev.map(interval => {
        // Pause laps have no lengths — keep distance at 0
        if (!interval.lengths || interval.lengths.length === 0) {
          return { ...interval, length: 0, pace: '' };
        }

        const activeCount = interval.lengths.filter((l: any) => l.type === 'active').length;
        if (activeCount === 0) {
          return { ...interval, length: 0, pace: '' };
        }

        const newDistance = activeCount * poolLength;
        const time = parseFloat(interval.time) || 0;

        // Recalculate pace per 100m
        let newPace = '';
        if (newDistance > 0 && time > 0) {
          const pacePer100 = (time / newDistance) * 100;
          const mins = Math.floor(pacePer100 / 60);
          const secs = Math.round(pacePer100 % 60);
          newPace = `${mins}:${secs < 10 ? '0' : ''}${secs}`;
        }

        return { ...interval, length: newDistance, pace: newPace };
      });

      // Also update lap distances in fix preview using the recalculated intervals
      setFixPreview((prevPreview: any) => {
        if (!prevPreview || !prevPreview.changes) return prevPreview;
        return {
          ...prevPreview,
          changes: prevPreview.changes.map((change: any) => {
            const lap = updated[change.lapIndex];
            if (lap) {
              return { ...change, lapDistance: lap.length };
            }
            return change;
          }),
        };
      });

      return updated;
    });
  }, [poolLength]);

  const toggleTheme = () => {
    setTheme(prev => prev === 'light' ? 'dark' : 'light');
  };

  const toggleRow = (index: number) => {
    setExpandedRows(prev => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  };

  // Get CSS class for stroke type
  const getStrokeClass = (stroke?: string): string => {
    switch (stroke) {
      case 'freestyle': return styles.strokeFreestyle;
      case 'backstroke': return styles.strokeBackstroke;
      case 'breaststroke': return styles.strokeBreaststroke;
      case 'butterfly': return styles.strokeButterfly;
      case 'drill': return styles.strokeDrill;
      case 'mixed':
      case 'im': return styles.strokeMixed;
      default: return '';
    }
  };

  // Detect suspicious lengths using same thresholds as backend semiAutomaticFix
  const getSuspiciousLengths = (lengths: any[]): { split: Set<number>; merge: Set<number> } => {
    const split = new Set<number>();
    const merge = new Set<number>();
    if (lengths.length < 2) return { split, merge };

    const activeLengths = lengths.filter((l: any) => l.type === 'active' && l.stroke !== 'drill');
    if (activeLengths.length < 2) return { split, merge };

    const times = activeLengths.map((l: any) => parseFloat(l.time) || 0);
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    const sorted = [...times].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];

    const splitThreshold = avg * 1.5;
    const veryShortThreshold = median * 0.5;

    lengths.forEach((l: any, idx: number) => {
      if (l.type !== 'active' || l.stroke === 'drill') return;
      const t = parseFloat(l.time) || 0;
      if (t > splitThreshold) split.add(idx);
      if (t < veryShortThreshold) merge.add(idx);
    });

    return { split, merge };
  };

  const handleValidation = async (fileToValidate?: File) => {
    const file = fileToValidate ?? selectedFile;
    if (!file) {
      setError('Please select a FIT file first');
      return;
    }

    setLoading(true);
    const formData = new FormData();
    formData.append('file', file);

    try {
      const response = await fetch(`${import.meta.env.VITE_API_URL}/api/validate`, {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Server error: ${errorText}`);
      }

      const result = await response.json();

      if (result.valid && result.intervals) {
        setIntervals(result.intervals);
        setError(null);
        setExpandedRows(new Set());
        if (result.poolLength) {
          setPoolLength(result.poolLength);
        }
        if (result.poolLengthUnit) {
          setPoolLengthUnit(result.poolLengthUnit);
        }
      } else {
        setError(result.error || 'No valid data found.');
        return;
      }

      if (suggestFixes) {
        const analyzeFormData = new FormData();
        analyzeFormData.append('file', file);
        const analyzeResponse = await fetch(`${import.meta.env.VITE_API_URL}/api/analyze-fix`, {
          method: 'POST',
          body: analyzeFormData,
        });
        if (analyzeResponse.ok) {
          const preview = await analyzeResponse.json();
          setFixPreview(preview);
        }
      } else {
        setFixPreview(null);
      }
    } catch (err: any) {
      console.error('Upload failed:', err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleFileSelect = (file: File | null) => {
    setSelectedFile(file);
    if (file) {
      handleValidation(file);
    } else {
      setIntervals([]);
      setFixPreview(null);
      setError(null);
    }
  };

  const handleExport = async (applyFixes?: boolean) => {
    if (!selectedFile) {
      setError('No file selected for export');
      return;
    }

    const formData = new FormData();
    formData.append('file', selectedFile);

    const editsToSend = intervals.map(row => ({
      interval: row.interval,
      type: row.type,
      length: row.length,
      swim_stroke: row.swim_stroke,
    }));
    formData.append('edits', JSON.stringify(editsToSend));
    formData.append('semiAutomatic', (applyFixes ?? semiAutomaticFix).toString());
    if (poolLength !== null && poolLength > 0) {
      formData.append('poolLength', poolLength.toString());
      formData.append('poolLengthUnit', poolLengthUnit);
    }

    const response = await fetch(`${import.meta.env.VITE_API_URL}/api/export-fit`, {
      method: 'POST',
      body: formData,
    });

    if (!response.ok) {
      setError('Export failed');
      return;
    }

    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const baseName = selectedFile.name.replace(/\.fit$/i, '');
    const now = new Date();
    const timestamp = now.toISOString().replace(/[-:]/g, '').replace('T', '_').split('.')[0];
    link.download = `${baseName}_fixed_${timestamp}.fit`;
    link.click();
  };

  return (
    <div className={styles.container}>
      <Header theme={theme} onToggleTheme={toggleTheme} />

      <main className={styles.main}>
        <p className={styles.intro}>
          Select a swimming activity file (.fit) to view &amp; analyze its intervals.
        </p>

        <FileUpload onFileSelected={handleFileSelect} />

        {loading && (
          <p className={styles.loadingText}>
            <span className={styles.spinner} />
            Analyzing file...
          </p>
        )}

        <label className={styles.checkboxLabel}>
          <input
            type="checkbox"
            checked={suggestFixes}
            onChange={(e) => setSuggestFixes(e.target.checked)}
          />
          Suggest semi-automatic fixes
        </label>

        {intervals.length > 0 && (
          <div className={styles.poolLengthControl}>
            <label>
              Pool length:
              <input
                type="number"
                value={poolLength ?? ''}
                onChange={(e) => setPoolLength(e.target.value ? parseFloat(e.target.value) : null)}
                placeholder="25"
                min="1"
                step="0.5"
                style={{ width: '4rem', margin: '0 0.5rem' }}
              />
              <select
                value={poolLengthUnit}
                onChange={(e) => setPoolLengthUnit(e.target.value)}
                style={{ marginLeft: '0.5rem' }}
              >
                <option value="metric">meters</option>
                <option value="statute">yards</option>
              </select>
            </label>
          </div>
        )}

        {error && (
          <div className={styles.errorBox}>
            <strong>Error:</strong> {error}
          </div>
        )}

        {fixPreview && fixPreview.changes.length > 0 && (
          <div className={styles.suggestionsPanel}>
            <h4 className={styles.suggestionsTitle}>Suggested Fixes</h4>
            <p className={styles.suggestionsSummary}>
              {fixPreview.summary.total} issue(s) detected: {fixPreview.summary.splits} split(s), {fixPreview.summary.merges} merge(s), {fixPreview.summary.strokeFixes} stroke fix(es)
            </p>
            <ul className={styles.suggestionsList}>
              {fixPreview.changes.map((change: any, i: number) => (
                <li key={i}>
                  <strong>Lap {change.lapIndex + 1}</strong> ({change.lapDistance}m): {change.description}
                </li>
              ))}
            </ul>
            <Button variant="success" onClick={() => handleExport(true)}>
              Apply Fixes &amp; Export .FIT
            </Button>
          </div>
        )}

        {intervals.length > 0 && (
          <div className={styles.tableContainer}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.expandCell}></th>
                  <th>#</th>
                  <th>Type</th>
                  <th>Length, m</th>
                  <th>Elapsed time</th>
                  <th>Pace (/100m)</th>
                  <th>Strokes</th>
                  <th>Swolf</th>
                  <th>Stroke type</th>
                </tr>
              </thead>
              <tbody>
                {intervals.map((row, index) => {
                  const suspicious = row.lengths ? getSuspiciousLengths(row.lengths) : { split: new Set(), merge: new Set() };
                  const strokeClass = row.type === 'swim' ? getStrokeClass(row.swim_stroke) : '';

                  return (
                    <React.Fragment key={index}>
                      <tr className={strokeClass}>
                        <td className={styles.expandCell}>
                          {row.lengths && row.lengths.length > 0 && (
                            <button
                              onClick={() => toggleRow(index)}
                              className={styles.expandButton}
                              title={expandedRows.has(index) ? 'Collapse lengths' : 'Expand lengths'}
                            >
                              {expandedRows.has(index) ? '▼' : '▶'}
                            </button>
                          )}
                        </td>
                        <td>{row.interval}</td>
                        <td>{row.type}</td>
                        <td>{row.length}</td>
                        <td>{row.time_str}</td>
                        <td>{row.pace}</td>
                        <td>{row.strokes}</td>
                        <td>{row.swolf}</td>
                        <td>{row.swim_stroke}</td>
                      </tr>
                      {expandedRows.has(index) && row.lengths && row.lengths.length > 0 && (
                        <tr>
                          <td colSpan={9} className={styles.lengthsPanel}>
                            <table className={styles.lengthsTable}>
                              <thead>
                                <tr>
                                  <th>Length #</th>
                                  <th>Time</th>
                                  <th>Strokes</th>
                                  <th>Swolf</th>
                                  <th>Stroke</th>
                                  <th>Type</th>
                                  <th>Flag</th>
                                </tr>
                              </thead>
                              <tbody>
                                {row.lengths.map((len: any, lenIdx: number) => {
                                  const isSplit = suspicious.split.has(lenIdx);
                                  const isMerge = suspicious.merge.has(lenIdx);
                                  const rowClass = isSplit ? styles.suspiciousSplit : isMerge ? styles.suspiciousMerge : '';

                                  return (
                                    <tr key={lenIdx} className={rowClass}>
                                      <td>{len.index}</td>
                                      <td>{len.time_str} ({len.time}s)</td>
                                      <td>{len.strokes}</td>
                                      <td>{len.swolf ?? '—'}</td>
                                      <td>{len.stroke}</td>
                                      <td>
                                        <span className={`${styles.typeBadge} ${len.type === 'active' ? styles.typeBadgeActive : styles.typeBadgeIdle}`}>
                                          {len.type}
                                        </span>
                                      </td>
                                      <td>
                                        {isSplit && (
                                          <span className={`${styles.flagBadge} ${styles.flagBadgeSplit}`}>
                                            Split?
                                          </span>
                                        )}
                                        {isMerge && (
                                          <span className={`${styles.flagBadge} ${styles.flagBadgeMerge}`}>
                                            Merge?
                                          </span>
                                        )}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>

            <div className={styles.actions}>
              <DownloadJSON data={intervals} fileName="updated_swim_activity" />
              <label className={styles.checkboxLabel}>
                <input
                  type="checkbox"
                  checked={semiAutomaticFix}
                  onChange={(e) => setSemiAutomaticFix(e.target.checked)}
                />
                Semi-automatic lap fix
              </label>
              <Button variant="primary" onClick={() => handleExport()}>
                Export .FIT File
              </Button>
            </div>
          </div>
        )}
      </main>

      <Footer />
    </div>
  );
};

export default App;
