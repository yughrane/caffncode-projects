import { testForms, testPage } from './forms.js';

testPage('/');
testPage('/clipdrop/');
testForms('/', ['bug']);
testForms('/clipdrop/', ['contact', 'bug']);
