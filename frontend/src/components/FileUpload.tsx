import React, { useState } from 'react';
import styles from './FileUpload.module.css';

type FileUploadProps = {
  onFileSelected: (file: File | null) => void;
};

const FileUpload: React.FC<FileUploadProps> = ({ onFileSelected }) => {
  const [fileName, setFileName] = useState<string>('No file chosen');

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files ? e.target.files[0] : null;
    onFileSelected(file);
    setFileName(file ? file.name : 'No file chosen');
  };

  return (
    <div className={styles.uploadContainer}>
      <input
        type="file"
        id="fitFileInput"
        accept=".fit"
        onChange={handleFileChange}
        className={styles.fileInput}
      />
      <label htmlFor="fitFileInput" className={styles.fileLabel}>
        Choose .FIT File
      </label>
      <p className={styles.fileName}>{fileName}</p>
    </div>
  );
};

export default FileUpload;
