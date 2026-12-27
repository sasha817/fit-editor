import styles from './DownloadJSON.module.css';

export function DownloadJSON({ data, fileName }: { data: any; fileName: string }) {
  const handleDownload = () => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${fileName}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  return (
    <button onClick={handleDownload} className={styles.button}>
      Export Data
    </button>
  );
}
