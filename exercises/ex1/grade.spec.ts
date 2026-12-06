import { defineGradeSpec } from '../../grader/grade-spec';
import { gradeEx1 } from './exercise';

// One test per submission in .work/ex1/manifest.json.
defineGradeSpec('ex1', gradeEx1);
