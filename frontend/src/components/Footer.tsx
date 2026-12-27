import React from 'react';
import styles from './Footer.module.css';

const Footer: React.FC = () => {
  return (
    <footer className={styles.footer}>
      <p>
        Disclaimer: This software is provided “as is”, without any warranty of any kind,
        express or implied.
      </p>
    </footer>
  );
};

export default Footer;
